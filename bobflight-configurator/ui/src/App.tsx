import { ActionDock, useActionDock } from "./components/ActionDock";
import { browserConfirm } from "./components/storageRefresh";
import { useRef, useState } from "react";
import { HostProvider, useHost } from "./hooks/useHost";
import { ConnectPage } from "./pages/ConnectPage";
import { StatusPage } from "./pages/StatusPage";
import { RatesPage } from "./pages/RatesPage";
import { PidPage } from "./pages/PidPage";
import { FiltersPage } from "./pages/FiltersPage";
import { CliPage } from "./pages/CliPage";
import { FlasherPage } from "./pages/FlasherPage";
import { SetupPage } from "./pages/SetupPage";
import { PortsPage } from "./pages/PortsPage";
import { ConfigurationPage } from "./pages/ConfigurationPage";
import { PowerBatteryPage } from "./pages/PowerBatteryPage";
import { FailsafePage } from "./pages/FailsafePage";
import { BeeperPage } from "./pages/BeeperPage";
import { ReceiverPage } from "./pages/ReceiverPage";
import { ModesPage } from "./pages/ModesPage";
import { MotorsPage } from "./pages/MotorsPage";
import { SensorsPage } from "./pages/SensorsPage";
import { BlackboxPage } from "./pages/BlackboxPage";
import { PresetsPage } from "./pages/PresetsPage";
import { OlderFirmwareBanner } from "./components/OlderFirmwareBanner";

const revision = typeof __CONFIGURATOR_REVISION__ === "string" ? __CONFIGURATOR_REVISION__ : "unknown";
const devServer = typeof __CONFIGURATOR_DEV_SERVER__ !== "undefined" && __CONFIGURATOR_DEV_SERVER__;

type Tab =
  | "blackbox"
  | "flasher"
  | "connect"
  | "setup"
  | "ports"
  | "configuration"
  | "power"
  | "failsafe"
  | "beeper"
  | "receiver"
  | "modes"
  | "motors"
  | "sensors"
  | "status"
  | "rates"
  | "pid"
  | "filters"
  | "presets"
  | "cli";

const GATED_TABS: ReadonlySet<Tab> = new Set([
  "blackbox",
  "setup",
  "ports",
  "configuration",
  "power",
  "failsafe",
  "beeper",
  "receiver",
  "modes",
  "motors",
  "sensors",
  "status",
  "rates",
  "pid",
  "filters",
  "presets",
  "cli",
]);

/** F2 (Audit 2) banner, frozen by the Config Lead: shown on every tab. */
export const SETTINGS_NOT_LOADED_BANNER =
  "Settings are unverified and arming is blocked (settings-not-loaded). Check the storage report before deciding how to recover.";

export function Shell() {
  const dock = useActionDock();
  const [tab, setTab] = useState<Tab>("flasher");
  const [flashBusy, setFlashBusy] = useState(false);
  const { connectionStatus, postFlashGate, status } = useHost();

  const [restoreBusy, setRestoreBusy] = useState(false);
  const stayOnSetup = tab === "setup" && restoreBusy && connectionStatus === "connected" && !postFlashGate;

  const filtersDirty = useRef(false);
  const modesDirty = useRef(false);
  const beeperDirty = useRef(false);
  const mountingDirty = useRef(false);

  function selectTab(id: Tab) {
    if (stayOnSetup && id !== "setup") return;
    if (flashBusy && id !== "flasher") return;
    if (postFlashGate && GATED_TABS.has(id)) {
      return;
    }
    if (tab === "filters" && id !== tab && filtersDirty.current &&
        !browserConfirm("Discard your local Filters edits and leave this page? Cancel keeps your edits.")) return;
    if (tab === "modes" && id !== tab && modesDirty.current &&
        !browserConfirm("Discard your local Modes edits and leave this page? Cancel keeps your edits.")) return;
    if (tab === "beeper" && id !== tab && beeperDirty.current &&
        !browserConfirm("Discard your local Beeper edits and leave this page? Cancel keeps your edits.")) return;
    if (tab === "sensors" && id !== tab && mountingDirty.current &&
        !browserConfirm("Discard your local mounting edits and leave Sensors? Cancel keeps your edits. Leaving does not undo controller changes.")) return;
    setTab(id);
    // Selecting a low sidebar item can scroll the action row off screen.
    window.scrollTo(0, 0);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">B</span>
          <div>
            <h1>BobFlight Configurator</h1>
            <p className="muted">Clean-room UI · CLI over USB CDC</p>
            <small className="muted" title="Local edits and hot updates may differ from this commit.">
              {devServer ? "Dev server start revision" : "Build revision"} · {revision}
            </small>
          </div>
        </div>
        <div className="page-dock" data-page={tab} role="group" aria-label="Connection and page actions">
          <div
            className={`conn-indicator conn-${connectionStatus}`}
            title={connectionStatus}
          >
            <span className="dot" />
            {connectionStatus}
          </div>
          {dock.slots}
          {stayOnSetup && (
            <p className="dock-feedback" role="status">
              Restore in progress. Navigation resumes after storage checks.
              Cancel restore stops remaining changes. It cannot undo changes already in RAM.
            </p>
          )}
        </div>
      </header>
      {connectionStatus === "connected" && status?.settings_ok === "no" && (
        <div className="banner-warn" role="alert" data-testid="settings-not-loaded-banner">
          {SETTINGS_NOT_LOADED_BANNER}
        </div>
      )}
      <OlderFirmwareBanner onOpenFlasher={() => selectTab("flasher")} />
      <div className="body">
        <nav className="sidenav" aria-label="Main">
          {(
            [
              ["flasher", "Flasher"],
              ["connect", "Connect"],
              ["setup", "Setup"],
              ["ports", "Ports"],
              ["configuration", "Configuration"],
              ["power", "Power & Battery"],
              ["failsafe", "Failsafe"],
              ["beeper", "Beeper"],
              ["receiver", "Receiver"],
              ["modes", "Modes"],
              ["motors", "Motors"],
              ["sensors", "Sensors"],
              ["blackbox", "Blackbox"],
              ["status", "Status"],
              ["rates", "Rates"],
              ["pid", "PID"],
              ["filters", "Filters"],
              ["presets", "Presets"],
              ["cli", "CLI"],
            ] as const
          ).map(([id, label]) => {
            const gated = (stayOnSetup && id !== "setup") || (postFlashGate && GATED_TABS.has(id)) || (flashBusy && id !== "flasher");
            return (
              <button
                key={id}
                type="button"
                className={tab === id ? "active" : ""}
                disabled={gated}
                title={
                  stayOnSetup && id !== "setup"
                    ? "Wait for restore to finish or use Cancel restore in Setup."
                    : gated
                    ? "Finish or cancel flashing, then reconnect the live CDC board for automatic target/version verification"
                    : undefined
                }
                onClick={() => selectTab(id)}
              >
                {label}
                {id === "setup" && <small aria-hidden="true" className="storage-route">Storage &amp; backups</small>}
                {gated && !stayOnSetup ? " 🔒" : ""}
              </button>
            );
          })}
        </nav>
        <ActionDock.Provider value={tab === "connect" || tab === "cli" ? null : dock.targets}>
        <main>
          {postFlashGate && GATED_TABS.has(tab) && (
            <div className="banner-warn" role="status">
              Config tabs locked after firmware flash. Use Connect to reattach
              the live CDC board for automatic target/version verification.
            </div>
          )}
          <div hidden={tab !== "flasher"}><FlasherPage onBusyChange={setFlashBusy} /></div>
          {tab === "connect" && <ConnectPage />}
          {tab === "setup" && <SetupPage onRestoreBusy={setRestoreBusy} />}
          {tab === "ports" && <PortsPage />}
          {tab === "configuration" && <ConfigurationPage />}
          {tab === "power" && <PowerBatteryPage />}
          {tab === "failsafe" && <FailsafePage />}
          {tab === "beeper" && <BeeperPage dirtyRef={beeperDirty} />}
          {tab === "receiver" && <ReceiverPage />}
          {tab === "modes" && <ModesPage dirtyRef={modesDirty} />}
          {tab === "motors" && <MotorsPage />}
          {tab === "sensors" && <SensorsPage dirtyRef={mountingDirty} />}
          <BlackboxPage visible={tab === 'blackbox'} />
          {tab === "status" && <StatusPage />}
          {tab === "rates" && <RatesPage />}
          {tab === "pid" && <PidPage />}
          {tab === "filters" && <FiltersPage dirtyRef={filtersDirty} />}
          {tab === "presets" && <PresetsPage />}
          {tab === "cli" && <CliPage />}
        </main>
        </ActionDock.Provider>
      </div>
    </div>
  );
}

export function App() {
  return (
    <HostProvider>
      <Shell />
    </HostProvider>
  );
}
