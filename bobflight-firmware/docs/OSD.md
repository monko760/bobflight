# BobFlight OSD core

`src/drivers/osd.c` implements a shared 30-column by 16-row character display
model and two transport backends:

- **Digital:** MSPv1 `DISPLAYPORT` (command 182) `WRITE_STRING` messages,
  including the row, column, attribute and text fields, followed by `DRAW`;
  only changed spans are sent after the first frame.
- **Analog:** MAX7456/AT7456E VM0 setup and incremental display-memory writes
  using DMAH/DMAL/DMDI with auto-increment. PAL uses 16 visible rows and NTSC
  uses 13; standard selection is explicit.

The render model includes arm state, flight mode and timer, battery voltage,
current and consumed capacity, CRSF LQ/RSSI, GPS satellite count, ground speed,
altitude, vertical speed, heading, home range/bearing, throttle, a compact
attitude horizon, and prioritized warning text. Each sensor group has an
explicit validity bit; missing readings render blank. Battery warning state
comes from the caller so the configured cell count and warning threshold stay
authoritative. Placement can be changed per item with bounds-checked
`osd_set_placement`.

Both backends use callbacks. A board supplies the UART write callback for
digital output and a register-write callback for analog SPI. The analog caller
owns bus configuration, chip select, and arbitration. Callbacks must return
false on transport failure; the renderer keeps its previous-frame snapshot
unchanged so the next flush retries.

## Hardware integration status

This is a host-tested OSD core, not an enabled board feature yet. BobFlight's
Kakute F7 HDV board definition does not declare the MAX7456 SPI bus,
chip-select, video standard, or a display UART. The Matek F722-PX board notes
an onboard Frsky Pixel OSD on UART6 but excludes that UART from its declared
ports; that note is not a working OSD transport. No board currently enables an
OSD transport, and no runtime task feeds live flight data into the renderer.
Hardware support must wait for verified board wiring and an explicit resource
owner; those facts must not be inferred from a board name. The core can be
exercised without hardware through `osd_render_and_backends`.

The backend intentionally does not upload font glyphs into MAX7456 NVM. It
uses the installed standard character set and writes printable ASCII cells.
Font provisioning and board-specific link configuration can be added after a
verified target is selected.

For the ordered board-integration plan, acceptance checks, and contributor
handoff, see [`OSD-NEXT-STEPS.md`](OSD-NEXT-STEPS.md).
