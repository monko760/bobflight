/* SPDX-License-Identifier: Apache-2.0 */
// Run with node --test scripts/test-connect-page.mjs. No browser or serial API.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { transformSync } from "esbuild";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const require = createRequire(import.meta.url);
// Load the real TSX with only the UI dependencies allowed below.
function load(file, stubs = {}) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const { code } = transformSync(source, { loader: "tsx", jsx: "automatic", format: "cjs" });
  const module = {};
  compileFunction(code, ["module", "require"], { filename: file })(module, (name) => {
    if (name === "react-dom" || name === "react" || name === "react/jsx-runtime") return require(name);
    assert.ok(Object.hasOwn(stubs, name), `Unexpected import: ${name}`);
    return stubs[name];
  });
  return module.exports;
}
const { installFakeDom } = load("./fixtures/fakeDom.ts");

test("Connect keeps port selection separate from connection and preserves diagnostics", async (t) => {
  const { container } = installFakeDom();
  const root = createRoot(container);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => {
    act(() => root.unmount());
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.window;
  });
  const calls = [];
  const port = { path: "webserial:example", friendlyName: "Example" };
  const warning = "Incomplete sensors response: terminator missing (sensors_end: 1). " +
    "Reconnect for a fresh report. Verify any pending changes before repeating an action.";
  let diagnostic = warning;
  let list, choose, finish, finishPoll;
  const context = {
    connectionStatus: "disconnected",
    lastError: null,
    setLastError(value) { context.lastError = value; },
    clearCli() { calls.push("clear"); },
    pollAfterConnect() {
      calls.push("poll");
      if (calls.at(-2)?.transport === "webserial") {
        return new Promise(resolve => { finishPoll = resolve; });
      }
    },
    host: {
      getLastError: () => diagnostic,
      enumeratePorts() { calls.push("list"); return new Promise(resolve => { list = resolve; }); },
      requestPort() { calls.push("choose"); return new Promise(resolve => { choose = resolve; }); },
      connect(options) { calls.push(options); return new Promise(resolve => { finish = resolve; }); },
      disconnect() { calls.push("disconnect"); },
    },
  };
  const { ConnectPage } = load("../src/pages/ConnectPage.tsx", {
    "../components/PageStateHeader": load("../src/components/PageStateHeader.tsx", {
      "./ActionDock": load("../src/components/ActionDock.tsx"),
    }),
    "../hooks/useHost": { useHost: () => context },
    "../protocol": { MOCK_PORT_PATH: "mock:example", isWebSerialAvailable: () => true, getDefaultBaudRates: () => [115200] },
  });
  function render(state) {
    context.connectionStatus = state;
    act(() => root.render(createElement(ConnectPage)));
  }
  const buttons = () => container.findAll(e => e.tagName === "BUTTON");
  function click(index) {
    const button = buttons()[index];
    assert.ok(!button.hasAttribute("disabled"));
    const key = Object.keys(button).find(k => k.startsWith("__reactProps$"));
    act(() => button[key].onClick());
  }
  const snapshots = {};
  function record(step, disabled) {
    const controls = container.findAll(e => ["INPUT", "BUTTON", "SELECT"].includes(e.tagName));
    // Demo, chooser, port, baud, connect/disconnect.
    assert.equal(controls.length, 5);
    const actual = controls.filter(e => e.hasAttribute("disabled"))
      .map(e => e.getAttribute("id") || buttons().indexOf(e));
    assert.deepEqual(actual, disabled, step);
    snapshots[step] = container.textContent;
  }
  const all = ["use-mock", 0, "port", "baud", 1];
  render("disconnected");
  record("pending", ["port", 1]);
  await act(async () => list([]));
  record("empty", ["port", 1]);

  // A failed status refresh can leave a page error across a host disconnect.
  const prior = "CLI command timed out with empty response";
  const incomplete = warning + " Text received before timeout.";
  context.lastError = prior;
  diagnostic = incomplete;
  for (const state of ["error", "disconnected"]) {
    render(state);
    record("both", ["port", 1]);
    assert.ok(snapshots.both.includes(prior));
    assert.ok(snapshots.both.includes(incomplete), "retained page error hid the host report warning");
    assert.match(snapshots.both, /Host report error/);
  }
  context.lastError = incomplete;
  render("disconnected");
  assert.equal(container.textContent.split(incomplete).length, 2, "same warning appears once");
  context.lastError = prior;
  diagnostic = null;
  render("disconnected");
  assert.ok(!container.textContent.includes(incomplete));
  assert.deepEqual(calls, ["list"]);
  context.lastError = null;
  diagnostic = warning;
  render("disconnected");
  click(0);
  record("chooser", all);
  await act(async () => choose(port));
  record("refresh", all);
  await act(async () => list([port]));
  record("listed", []);
  render("reconnecting");
  record("reconnecting", []);
  render("error");
  record("error", []);
  render("connecting");
  record("connecting", [1]);
  render("disconnected");
  click(1);
  record("opening", all);
  await act(async () => finish());
  render("connected");
  record("checking", all);
  await act(async () => finishPoll());
  diagnostic = null;
  render("connected");
  record("connected", all.slice(0, -1));
  await act(async () => click(1));
  render("disconnected");
  record("returned", []);
  assert.deepEqual(calls, ["list", "choose", "list", "clear",
    { path: port.path, baudRate: 115200, transport: "webserial" }, "poll", "disconnect"]);

  // A fresh visit with an already-listed port needs no chooser. A status
  // transition alone does not refresh that list, so it may become stale.
  act(() => root.render(null));
  render("disconnected");
  await act(async () => list([port]));
  record("alreadyListed", []);
  assert.equal(buttons()[0].getAttribute("class"), "ghost");
  assert.equal(buttons()[1].getAttribute("class"), "primary");
  assert.match(snapshots.alreadyListed, /already selected.*Connect/i);
  assert.ok(snapshots.alreadyListed.includes("Selected port: Example (webserial:example)"));
  render("connected");
  diagnostic = "Synthetic port lost";
  render("error");
  record("lost", []);
  assert.match(snapshots.lost, /listed port may be unavailable/i);
  assert.match(snapshots.lost, /Last reported errorSynthetic port lost/);
  render("disconnected");
  record("lostDisconnected", []);
  context.lastError = "Failed to execute 'open' on 'SerialPort': Failed to open serial port.";
  render("disconnected");
  record("openFailed", []);
  assert.ok(snapshots.openFailed.includes(context.lastError));
  assert.doesNotMatch(snapshots.openFailed, /Synthetic port lost/);
  context.lastError = null;
  render("reconnecting");
  record("resuming", []);
  assert.match(snapshots.resuming, /Reconnecting… Wait/);
  assert.doesNotMatch(snapshots.resuming, /already selected|listed port may be unavailable/i);
  assert.ok(buttons().every(b => b.getAttribute("class") === "ghost"));
  render("connected");
  record("resumed", all.slice(0, -1));
  assert.doesNotMatch(snapshots.resumed, /Reconnecting…|already selected/i);
  assert.match(snapshots.resumed, /Last reported errorSynthetic port lost/);

  assert.ok(snapshots.checking.includes(warning));
  assert.match(snapshots.checking, /Checking connection details…/);
  assert.doesNotMatch(snapshots.checking, /Connecting…/);
  assert.match(snapshots.openFailed, /Port availability is unconfirmed/);
  assert.match(snapshots.lostDisconnected, /Port availability is unconfirmed/);
  assert.match(snapshots.lostDisconnected, /Synthetic port lost/);
  assert.match(snapshots.resumed, /Check whether the reported issue still applies/);
  assert.doesNotMatch(snapshots.connected, /reported issue still applies/);
  context.lastError = warning;
  render("connected");
  record("retained", all.slice(0, -1));
  assert.ok(snapshots.retained.includes(warning));
  assert.doesNotMatch(snapshots.retained, /Synthetic port lost/);
  assert.match(snapshots.retained, /Check whether the reported issue still applies/);
  context.lastError = null;

  // On the next visit the lost port is absent from the synthetic list.
  act(() => root.render(null));
  render("disconnected");
  await act(async () => list([]));
  record("missing", ["port", 1]);
  assert.match(snapshots.missing, /No USB port listed.*Request USB port/);
  assert.doesNotMatch(snapshots.missing, /webserial:example|Reconnecting…|already selected/);
  assert.ok(buttons()[0].getAttribute("class").includes("primary"));
  assert.deepEqual(calls.slice(7), ["list", "list"], "only the two remounts enumerate");

  act(() => root.render(null));
  render("disconnected");
  await act(async () => list([port, { path: "webserial:other" }]));
  record("multiple", []);
  assert.match(snapshots.multiple, /Select your port, then click Connect/);
  assert.doesNotMatch(snapshots.multiple, /already selected/i);

  // Returning to the page starts a new list request. Failure must not imply an empty list.
  act(() => root.render(null));
  render("disconnected");
  await act(async () => list(Promise.reject(new Error("mock enumeration failure"))));
  record("failed", ["port", 1]);
  assert.deepEqual(calls.slice(7), ["list", "list", "list", "list"]);
  assert.match(snapshots.failed, /Could not list USB ports/);
  assert.doesNotMatch(snapshots.failed, /Checking available|No USB port listed/);
  assert.match(snapshots.pending, /Checking available USB ports…/);
  assert.doesNotMatch(snapshots.pending, /No USB port/);
  assert.match(snapshots.empty, /No USB port listed/);
  assert.match(snapshots.chooser, /Choosing USB port…/);
  assert.doesNotMatch(snapshots.chooser, /Connecting…/);
  assert.match(snapshots.refresh, /Checking available USB ports…/);
  assert.match(snapshots.listed, /already selected.*Connect/i);
  assert.match(snapshots.reconnecting, /Reconnecting…/);
  assert.match(snapshots.connecting, /Connecting…/);
  assert.match(snapshots.opening, /Connecting…/);
  assert.ok(snapshots.error.includes("Last reported error" + warning));
  assert.ok(snapshots.connected.includes("Last reported error—"));
  assert.doesNotMatch(snapshots.connected, /Select your port|already selected|Incomplete sensors/);
  assert.match(snapshots.returned, /already selected.*Connect/i);

  // A session outlives the Connect form. Web Serial availability resets the
  // checkbox on remount, but cannot identify the existing session transport.
  const header = () => container.findAll(e => e.tagName === "HEADER")[0].textContent;
  const checkbox = () => container.findAll(e => e.getAttribute("id") === "use-mock")[0];
  const props = e => e[Object.keys(e).find(k => k.startsWith("__reactProps$"))];
  act(() => props(checkbox()).onChange({ target: { checked: true } }));
  await act(async () => list([{ path: "mock:example" }]));
  assert.match(header(), /Demo mode/);
  click(0);
  assert.equal(calls.at(-1).transport, "mock");
  await act(async () => finish());
  render("connected");
  const initial = header();
  assert.equal(props(checkbox()).checked, true);
  const beforeRemount = calls.length;
  act(() => root.render(null));
  render("connected");
  const checking = header();
  await act(async () => list([port]));
  record("demoRemounted", all.slice(0, -1));
  assert.equal(props(checkbox()).checked, false);
  assert.deepEqual(calls.slice(beforeRemount), ["list"]);
  for (const text of [header(), checking, initial]) {
    assert.match(text, /Connection · connected/);
    assert.doesNotMatch(text, /USB mode|Demo mode/);
  }
  assert.match(container.textContent, /Form selectionwebserial/);

  // Returning from Demo to USB can leave the previous selection in the form.
  await act(async () => click(1));
  render("disconnected");
  const start = calls.length;
  act(() => props(checkbox()).onChange({ target: { checked: true } }));
  await act(async () => list([{ path: "mock:example" }]));
  act(() => props(checkbox()).onChange({ target: { checked: false } }));
  record("switchPending", []);
  assert.doesNotMatch(snapshots.switchPending, /Selected port: mock:/);
  assert.match(snapshots.switchPending, /Previous Demo selection/);
  assert.equal(buttons()[1].getAttribute("class"), "ghost");
  await act(async () => list([port]));
  record("switchListed", []);
  assert.match(snapshots.switchListed, /Selected port: Example/);
  assert.doesNotMatch(snapshots.switchListed, /Previous Demo selection/);
  assert.deepEqual(calls.slice(start), ["list", "list"]);

  // A rejecting host stub also exercises the page's defensive failure path.
  act(() => props(checkbox()).onChange({ target: { checked: true } }));
  await act(async () => list([{ path: "mock:example" }]));
  act(() => props(checkbox()).onChange({ target: { checked: false } }));
  await act(async () => list(Promise.reject(new Error("mock list failed"))));
  record("switchFailed", []);
  assert.doesNotMatch(snapshots.switchFailed, /Selected port: mock:/);
  assert.match(snapshots.switchFailed, /Previous Demo selection/);
  assert.match(snapshots.switchFailed, /Could not list USB ports/);
  assert.ok(buttons()[0].getAttribute("class").includes("primary"));
  assert.equal(buttons()[1].getAttribute("class"), "ghost");
  click(0);
  await act(async () => choose(port));
  await act(async () => list([port]));
  record("switchRecovered", []);
  assert.match(snapshots.switchRecovered, /Selected port: Example/);
  assert.doesNotMatch(snapshots.switchRecovered, /Previous Demo selection/);
  assert.equal(buttons()[1].getAttribute("class"), "primary");
  assert.deepEqual(calls.slice(start), ["list", "list", "list", "list", "choose", "list"]);
});
