import { useCallback, useEffect, useMemo, useState } from "react";
import { PageStateHeader } from "../components/PageStateHeader";
import { useHost } from "../hooks/useHost";
import {
  getDefaultBaudRates,
  isWebSerialAvailable,
  MOCK_PORT_PATH,
  type PortInfo,
} from "../protocol";

function filterPorts(list: PortInfo[], mock: boolean): PortInfo[] {
  return mock
    ? list.filter((p) => p.path.startsWith("mock"))
    : list.filter((p) => p.path.startsWith("webserial:"));
}

export function ConnectPage() {
  const {
    host,
    connectionStatus,
    lastError,
    setLastError,
    pollAfterConnect,
    clearCli,
  } = useHost();
  const webSerialOk = useMemo(() => isWebSerialAvailable(), []);
  // When Web Serial is available, default to USB mode so the path is hard to miss.
  const [useMock, setUseMock] = useState(() => !isWebSerialAvailable());
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [path, setPath] = useState(() =>
    isWebSerialAvailable() ? "" : MOCK_PORT_PATH,
  );
  const [baud, setBaud] = useState(115200);
  const [listing, setListing] = useState<"pending" | "done" | "failed">("pending");
  const [action, setAction] = useState<"choose" | "refresh" | "connect" | "disconnect" | null>(null);
  const busy = action !== null;

  const applyPortList = useCallback((list: PortInfo[], mock: boolean) => {
    const filtered = filterPorts(list, mock);
    setPorts(filtered);
    if (mock) {
      setPath(MOCK_PORT_PATH);
    } else if (filtered.length === 0) {
      setPath("");
    } else {
      setPath((cur) =>
        filtered.some((p) => p.path === cur) ? cur : filtered[0].path,
      );
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setListing("pending");
    void host.enumeratePorts().then(
      (list) => {
        if (cancelled) return;
        applyPortList(list, useMock);
        setListing("done");
      },
      () => {
        if (!cancelled) setListing("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [host, useMock, applyPortList]);

  const connected = connectionStatus === "connected";
  const connecting = connectionStatus === "connecting";

  const reconnecting = connectionStatus === "reconnecting";
  const checkingPorts = listing === "pending" || action === "refresh";

  const portSelected = ports.find(port => port.path === path);
  const previousDemo = !useMock && portSelected?.path.startsWith("mock");
  const promptForPort = !connected && !connecting && !reconnecting && !busy
    && !checkingPorts && (listing === "failed" || !portSelected);

  const hostError = host.getLastError();
  const diagnostic = lastError ?? hostError;
  // Page and host errors have no shared timestamp. Keep both sources visible
  // when a retained page error would hide a missing report terminator.
  const separateReport = (connectionStatus === "error" || connectionStatus === "disconnected")
    && lastError != null && hostError !== lastError && hostError?.startsWith("Incomplete ")
    && hostError.includes(" response: terminator missing");

  function portHint() {
    if (useMock || !webSerialOk || connected) return null;
    if (action === "choose") return "Choosing USB port…";
    if (action === "disconnect") return "Disconnecting…";
    if (reconnecting) return "Reconnecting… Wait for the connection state to update.";
    if (connecting || action === "connect") return null;
    if (checkingPorts) return "Checking available USB ports…";
    if (listing === "failed") return "Could not list USB ports. Use Request USB port… to choose one.";
    if (!ports.length) return "No USB port listed. Click Request USB port… to choose one.";
    if (connectionStatus === "error") {
      return "The listed port may be unavailable. Check the selection or use Request USB port… to choose again.";
    }
    const caution = diagnostic ? "Port availability is unconfirmed. " : "";
    if (ports.length === 1 && portSelected) {
      return caution + "Port already selected. If it’s the right one, click Connect. Otherwise use Request USB port…";
    }
    return caution + "Select your port, then click Connect. If it’s missing, click Request USB port…";
  }
  const hint = portHint();

  async function onRequestUsbPort() {
    setAction("choose");
    setLastError(null);
    try {
      const info = await host.requestPort();
      setAction("refresh");
      setUseMock(false);
      // Refresh via getPorts() so already-permitted devices stay listed.
      const list = await host.enumeratePorts();
      const web = filterPorts(list, false);
      const merged = web.some((p) => p.path === info.path)
        ? web
        : [info, ...web];
      setPorts(merged);
      setListing("done");
      setPath(info.path);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(msg);
    } finally {
      setAction(null);
    }
  }

  async function onConnect() {
    setAction("connect");
    setLastError(null);
    try {
      clearCli();
      if (useMock) {
        await host.connect({
          path: path || MOCK_PORT_PATH,
          baudRate: baud,
          transport: "mock",
        });
      } else {
        if (!path) {
          throw new Error("Click Request USB port… first");
        }
        await host.connect({
          path,
          baudRate: baud,
          transport: "webserial",
        });
      }
      await pollAfterConnect();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(msg);
    } finally {
      setAction(null);
    }
  }

  async function onDisconnect() {
    setAction("disconnect");
    setLastError(null);
    try {
      await host.disconnect();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(msg);
    } finally {
      setAction(null);
    }
  }

  return (
    <div className="panel connect-page">
      <PageStateHeader
        title="Connect"
        status={
          <>
            <span className="badge">Connection · {connectionStatus}</span>
            {connectionStatus === "disconnected" && <span>{useMock ? "Demo mode" : "USB mode"}</span>}
            <span>
              {action === "choose" ? "Choosing port…" :
                action === "disconnect" ? "Disconnecting…" :
                action === "connect" && connected ? "Checking connection details…" :
                action === "connect" && connectionStatus === "disconnected" ? "Connecting…" :
                checkingPorts ? "Checking ports…" :
                listing === "failed" ? "Port list unavailable" :
                ports.length === 0 ? "No ports listed" :
                ports.length === 1 ? "1 port listed" : ports.length + " ports listed"}
            </span>
          </>
        }
      />
      <p className="muted">
        Connect over USB CDC (Web Serial) or use demo mode without hardware.
        Connection never arms the craft.
      </p>
      <p className="muted" style={{ marginTop: "-0.25rem" }}>
        Chrome must run on the computer with the USB flight controller.
      </p>

      <div className="row" style={{ alignItems: "center" }}>
        <label htmlFor="use-mock" style={{ display: "flex", gap: "0.5rem" }}>
          <input
            id="use-mock"
            type="checkbox"
            checked={useMock}
            disabled={connected || busy}
            onChange={(e) => setUseMock(e.target.checked)}
          />
          Demo mode (mock CDC — no USB)
        </label>
      </div>

      {!useMock && (
        <div className="row" style={{ marginTop: "0.75rem" }}>
          <button
            type="button"
            className={promptForPort ? "primary primary-lg" : "ghost"}
            disabled={connected || busy || !webSerialOk}
            onClick={() => void onRequestUsbPort()}
            title={
              webSerialOk
                ? "Choose a USB port if yours is missing from the list"
                : "Web Serial needs Chrome/Edge on localhost or https"
            }
          >
            Request USB port…
          </button>
          {!webSerialOk && (
            <span className="muted">
              Web Serial unavailable in this browser/context
            </span>
          )}
        </div>
      )}

      <div className="row" style={{ marginTop: "0.75rem" }}>
        <div>
          <label htmlFor="port">Port</label>
          <select
            id="port"
            value={path}
            disabled={connected || busy || (!useMock && ports.length === 0)}
            onChange={(e) => setPath(e.target.value)}
          >
            {ports.length === 0 && (
              <option value="">
                {useMock
                  ? "No mock ports"
                  : checkingPorts ? "Checking ports…" : "Select a USB port"}
              </option>
            )}
            {ports.map((p) => (
              <option key={p.path} value={p.path}>
                {p.friendlyName ? `${p.friendlyName} (${p.path})` : p.path}
              </option>
            ))}
          </select>
          {previousDemo && (
            <small className="selected-port muted">Previous Demo selection. Choose a USB port before connecting.</small>
          )}
          {!useMock && !previousDemo && portSelected && (
            <small className="selected-port muted">Selected port: {portSelected.friendlyName ? `${portSelected.friendlyName} (${path})` : path}</small>
          )}
          {hint && <p role="status" className="muted" style={{ marginTop: "0.35rem" }}>{hint}</p>}
        </div>
        <div>
          <label htmlFor="baud">Baud</label>
          <select
            id="baud"
            value={baud}
            disabled={connected || busy}
            onChange={(e) => setBaud(Number(e.target.value))}
          >
            {getDefaultBaudRates().map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="row" style={{ marginTop: "0.75rem" }}>
        {!connected ? (
          <button
            type="button"
            className={reconnecting || previousDemo || !path ? "ghost" : "primary"}
            disabled={busy || connecting || !path}
            onClick={() => void onConnect()}
          >
            {connecting || action === "connect" ? "Connecting…" : "Connect"}
          </button>
        ) : (
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => void onDisconnect()}
          >
            {action === "disconnect" ? "Disconnecting…" : "Disconnect"}
          </button>
        )}
      </div>

      <dl className="kv">
        <div>
          <dt>State</dt>
          <dd>
            <span className={`pill pill-${connectionStatus}`}>
              {reconnecting ? "Reconnecting…" : connectionStatus}
            </span>
          </dd>
        </div>
        <div>
          <dt>Form selection</dt>
          <dd>{useMock ? "mock" : "webserial"}</dd>
        </div>
        <div>
          <dt>{separateReport ? "Page error" : "Last reported error"}</dt>
          <dd>
            {diagnostic ?? "—"}
            {connected && diagnostic && (
              <p className="muted">Check whether the reported issue still applies. Connecting does not verify pending changes.</p>
            )}
          </dd>
        </div>
        {separateReport && (
          <div>
            <dt>Host report error</dt>
            <dd>{hostError}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
