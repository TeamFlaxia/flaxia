// Flaxia Computers: the compositor's access to the guest's buffers.
//
// Adapted from unkernel's own page (MIT, Copyright (C) 2026 Pooya Parsa):
// `wland` asks for a buffer handle a Wayland client committed; we open the
// guest's kwshm export by id and read the damaged spans. Reading in place
// (ShmFile.inPlace) copies nothing; otherwise each span is a round trip.
import type { KernelHandle, ShmFile } from 'unkernel/web';
import type { BufferHandle, HandleRead, HandleSource } from 'wland/engine';

function checkHandle(h: BufferHandle): asserts h is Extract<BufferHandle, { kind: 'kwshm' }> {
  if (h.kind !== 'kwshm') throw new Error(`a ${h.kind} buffer handle: the relay must run with --buffers kwshm`);
}

/** EAGAIN from readSync()/views(): the page list is being replaced or withdrawn. */
const again = (e: unknown) => (e as { code?: string }).code === 'EAGAIN';

/** The compositor's access to the guest's buffers: `vm.shm` (the `shm` option). */
export function handleSource(vm: KernelHandle): HandleSource<ShmFile> {
  const shm = vm.shm;
  if (!shm) throw new Error('Flaxia Computers needs the kwshm device (createKernel({ shm: true }))');
  const open = async (h: BufferHandle): Promise<ShmFile> => {
    checkHandle(h);
    const f = await shm.openId(h.id);
    if (f.size !== h.size) {
      void f.close();
      throw new Error(`kwshm export ${h.id}: ${f.size} bytes, the relay says ${h.size}`);
    }
    return f;
  };
  const close = (f: ShmFile): void => {
    void f.close();
  };
  const view = (f: ShmFile, offset: number, length: number): Uint8Array[] | null => {
    if (!f.inPlace) return null;
    try {
      return f.views(offset, length);
    } catch (e) {
      if (again(e)) return null;
      throw e;
    }
  };
  const readv = (f: ShmFile, reads: readonly HandleRead[]): void | Promise<void> => {
    if (f.inPlace) {
      try {
        for (const r of reads) f.readSync(r.offset, r.dst.length, r.dst);
        return;
      } catch (e) {
        if (!again(e)) throw e;
      }
    }
    return Promise.all(reads.map(async (r) => r.dst.set(await f.read(r.offset, r.dst.length)))).then(() => undefined);
  };
  const read = (f: ShmFile, offset: number, dst: Uint8Array): void | Promise<void> => readv(f, [{ offset, dst }]);
  return { open, close, view, readv, read };
}
