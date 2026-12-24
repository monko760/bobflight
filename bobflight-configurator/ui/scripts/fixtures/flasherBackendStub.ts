// SPDX-License-Identifier: Apache-2.0
export * from '../../src/flasher/index';
type Progress = { phase: string; bytesWritten: number; bytesTotal: number; message?: string };
const listeners = new Set<(p: Progress) => void>();
export const scenario = { lastOptions: null as any, available: true, picks: 0, flashes: 0, cancels: 0, inspects: 0,
  pick: async (): Promise<any> => ({vendorId:0x0483,productId:0xdf11,productName:'Test-only DFU'}),
  inspect: async (opts?: { expectedMcu?: string }): Promise<any> => ({
    vendorId: 0x0483, productId: 0xdf11, productName: 'Test-only DFU', opened: true,
    flashBytes: opts?.expectedMcu === 'F722' ? 512 * 1024 : 1024 * 1024, // F745/F405: 1 MiB
    layoutName: 'stub DFU layout',
  }),
  flash: async (): Promise<void> => {}, kinds: [] as string[],
  emit: (p: Progress) => { for (const cb of listeners) cb(p); },
};
export const isWebUsbAvailable = () => scenario.available;
export const webUsbUnavailableReason = () => scenario.available ? '' : 'Test browser has no WebUSB';
export function createFlasher(kind: 'mock' | 'webusb-dfu') {
  scenario.kinds.push(kind);
  return {kind, requestDevice: () => {scenario.picks++; return scenario.pick();},
    inspectDevice: (opts?: { expectedMcu?: string }) => { scenario.inspects++; return scenario.inspect(opts); },
    flash: async (_firmware: any, options: any) => {
      scenario.lastOptions=options; scenario.flashes++;
      try {
        return await scenario.flash();
      } catch (err) {
        scenario.emit({ phase: 'error', bytesWritten: 0, bytesTotal: 0, message: err instanceof Error ? err.message : String(err) });
        throw err;
      }
    },
    cancel: () => {scenario.cancels++;},
    onProgress: (cb: (p: Progress) => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; }};
}
