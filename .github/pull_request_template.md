## Change

- Contributor and roadmap ID or issue:
- What changed, why, and what stays out of scope:
- Dependencies, affected targets and compatibility risks:

## Evidence and limitations

<!-- Keep failed and skipped checks visible. Use “Not tested” for missing evidence or “N/A” with a reason. -->
- Software: commit, commands or CI links, expected vs observed results:
- Hardware: exact board revision, image, setup, observations and logs:
- Safety impact, known limitations and remaining checks:

<!-- UI: include repro steps or screenshots. Protocol: link fixtures. Flight controls: address arming, disarm, receiver loss and motor inhibition as applicable. -->
For release or support claims, link a completed [release review](https://github.com/monko760/bobflight/blob/main/RELEASE-REVIEW.md). A passing build does not qualify hardware.

## Contributor checks

- [ ] I confirm I have the right to submit this work under Apache-2.0. DCO commit sign-off is optional.
- [ ] Applicable tests, lint and builds passed.
- [ ] Documentation reflects behavior or schema changes.
- [ ] No secrets, customer data or vendored GPL sources or assets are included.

<!-- Keep each applicable block below, both for cross-component changes. Check only statements you can verify. -->

## [Firmware contribution guide](https://github.com/monko760/bobflight/blob/main/bobflight-firmware/CONTRIBUTING.md)

### Clean-room attestation
- [ ] I did **not** copy or adapt source from Betaflight, INAV, EmuFlight, Cleanflight, or other GPLv3 flight-controller trees (including `betaflight/config` board `config.h` / target files).
- [ ] I did **not** use those GPL sources as a reference while authoring this patch (no “read config.h then rewrite”).
- [ ] Board/pin data (if any) comes from OEM schematics, datasheets, or independent bring-up — or from this project’s **owned** board schema / reviewed import output — not from pasted GPL target files.
- [ ] I understand optional Betaflight config **import tools** treat BF files as external GPLv3 **input**; this PR does not vendor or relicense those files as Apache-2.0.

## [Configurator contribution guide](https://github.com/monko760/bobflight/blob/main/bobflight-configurator/CONTRIBUTING.md)

### Clean-room attestation
- [ ] I did **not** copy or adapt source from Betaflight Configurator (`betaflight/betaflight-configurator`) or other GPLv3 configurator / GCS trees.
- [ ] I did **not** use those GPL sources as a reference while authoring this patch (no “read BF Configurator then rewrite”).
- [ ] Protocol/UI behavior was taken from public specs, BobFlight docs, or black-box interop against a running FC — not from porting GPL configurator code.
- [ ] This PR does not vendor GPL configurator assets (HTML/JS/CSS/SVG/locale dumps, etc.).
