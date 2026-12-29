import { FormEvent, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { PageStateHeader } from "../components/PageStateHeader";
import { useHost } from "../hooks/useHost";
import { ARM_CLI_OLDER_FIRMWARE_TEXT, armCliIsCheckOnly, parseStatus } from "@bobflight/protocol";
import {
  ALLOWED_CLI_COMMANDS, parseCliInput, isBootloaderCommand,
  type CliCommand,
} from "../protocol";
import {
  BOOTLOADER_RESET_NOTE,
  BOOTLOADER_UNVERIFIED_NOTE,
  bootloaderConfirmLabel,
  bootloaderConfirmMessage,
  bootloaderConfirmTitle,
  isBootloaderResetAck,
} from "../protocol/bootloaderConfirm";

export function CliPage() {
  const { host, connectionStatus, cliLines, appendCli, refreshStatus } =
    useHost();
  const [input, setInput] = useState("");
  const [uiMessage, setUiMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<CliCommand | null>(null);
  const logRef = useRef<HTMLPreElement>(null);

  const connected = connectionStatus === "connected";

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [cliLines]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setUiMessage(null);
    if (!connected) {
      setUiMessage("Not connected.");
      return;
    }
    const cmd = parseCliInput(input);
    if (!cmd) {
      setUiMessage(
        "Rejected: command not allowlisted. Exact verbs plus patterned get/set for erpm_m1..m4, dshot_telem_m1..m4, and dshot_bidir (on|off) are accepted.",
      );
      return;
    }
    if (cmd === "arm" || cmd === "disarm" || cmd === "reboot" || cmd === "bench_switch" || isBootloaderCommand(cmd)) {
      setPending(cmd);
      return;
    }
    void send(cmd);
  }

  async function send(cmd: CliCommand) {
    setPending(null);
    setInput("");
    try {
      if (cmd === "arm") {
        // N2: firmware before N2 really arms on `arm`. Read `status` first and
        // send `arm` only when it reports `arm_cli: check` (check-only).
        if (!armCliIsCheckOnly(parseStatus(await host.sendCommand("status")))) {
          appendCli(`[blocked] arm not sent. ${ARM_CLI_OLDER_FIRMWARE_TEXT}`);
          setUiMessage(ARM_CLI_OLDER_FIRMWARE_TEXT);
          if (host.getConnectionStatus() === "connected") await refreshStatus();
          return;
        }
      }
      const reply = await host.sendCommand(cmd);
      if (isBootloaderCommand(cmd) && isBootloaderResetAck(reply)) {
        appendCli(`[bootloader] ${BOOTLOADER_RESET_NOTE}`);
      }
      if (cmd === "status" || cmd === "arm" || cmd === "disarm" || cmd === "save") {
        if (host.getConnectionStatus() === "connected") {
          await refreshStatus();
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      appendCli(`[error] ${msg}`);
      setUiMessage(msg);
      if (isBootloaderCommand(cmd)) appendCli(`[bootloader] ${BOOTLOADER_UNVERIFIED_NOTE}`);
    }
  }

  return (
    <div className="panel">
      <PageStateHeader
        title="CLI"
        status={
          <>
            <span className="badge">Connection · {connectionStatus}</span>
            <span>
              {pending !== null ? "Confirmation pending" :
                cliLines.length === 0 ? "No log entries" :
                cliLines.length === 1 ? "1 log entry" : cliLines.length + " log entries"}
            </span>
          </>
        }
      />
      <p><strong>PID diagnostics — no motor output:</strong> props removed, USB only. Send <code>pid_diag start</code> for zero rate demand, or <code>pid_diag start rx</code> for live receiver rate demand. Read <code>pid_diag</code> snapshots while gently rotating the board; <code>pid_diag stop</code> ends the session. This is an isolated Acro/rate calculation, not live stabilization or flight arming. No accelerometer calibration is required. Sessions expire after 60 seconds; invalid gyro, receiver loss in RX mode, calibration, motor activity or USB loss invalidates/stops the diagnostic. Do not run the motor commands below during this test.</p>
      <p>Props-off switch test: remove all propellers, connect USB and ESC power, put throttle and AUX1 low, then send <code>bench_switch</code>. AUX1 high runs all four motors at 8% for up to three seconds. AUX1 low stops them. Send <code>bench_stop</code> to cancel. Receiver/USB loss or raised throttle cancels the session; it also expires after 60 seconds. Flight remains disarmed and gyro readiness is not required.</p>
      <p className="muted">
        Allowlisted exact commands: {ALLOWED_CLI_COMMANDS.join(", ")}.
        Patterned get/set also accepted for eRPM / DShot telem / bidir:{" "}
        <code>get erpm_m1</code>…<code>get erpm_m4</code>,{" "}
        <code>get dshot_telem_m1</code>…<code>get dshot_telem_m4</code>,{" "}
        <code>get dshot_bidir</code>, <code>set dshot_bidir on</code> |{" "}
        <code>set dshot_bidir off</code>. Arm / disarm / reboot and bl
        (including bl discard) always ask for confirmation. On current firmware, <code>diff</code> and <code>diff all</code> print the same changed-settings report (all PID and rate profiles). This box lists <code>diff all</code>.
      </p>
      <pre className="console" ref={logRef}>
        {cliLines.length === 0 ? (
          <span className="muted">(no I/O yet)</span>
        ) : (
          cliLines.join("\n")
        )}
      </pre>
      <form className="row" onSubmit={onSubmit} style={{ marginTop: "0.75rem" }}>
        <div style={{ flex: 1 }}>
          <label htmlFor="cli-input">Command</label>
          <input
            id="cli-input"
            value={input}
            disabled={!connected}
            autoComplete="off"
            spellCheck={false}
            placeholder="version"
            onChange={(e) => setInput(e.target.value)}
          />
        </div>
        <button
          type="submit"
          className="primary"
          disabled={!connected || !input.trim()}
          style={{ alignSelf: "end" }}
        >
          Send
        </button>
      </form>
      {uiMessage && <p className="fail">{uiMessage}</p>}

      {pending && (
        <ConfirmDialog
          open
          title={pending === "arm" ? "Confirm arm check" : isBootloaderCommand(pending) ? bootloaderConfirmTitle(pending) : `Confirm ${pending}`}
          message={isBootloaderCommand(pending) ? bootloaderConfirmMessage(pending) : pending === 'bench_switch' ? 'Confirm all propellers are removed. This enables AUX1 to spin all four motors at 8% for up to three seconds. Keep throttle low. This is a bench test, not flight arming.' : pending === "arm" ? "Run an arm check? The exact CLI command 'arm' is sent only if status reports arm_cli: check (current firmware never arms from USB and replies with the first check that blocks arming). Older firmware can arm on this command, so it is never sent to it." : `Send the exact CLI command '${pending}'?`}
          confirmLabel={pending === "arm" ? "Run arm check" : isBootloaderCommand(pending) ? bootloaderConfirmLabel(pending) : `Send ${pending}`}
          danger={pending === "arm" || pending === "reboot" || pending === "bench_switch" || isBootloaderCommand(pending)}
          onCancel={() => setPending(null)}
          onConfirm={() => void send(pending)}
        />
      )}
    </div>
  );
}
