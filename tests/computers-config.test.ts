// Flaxia Computers: the boot defaults chosen from what the browser can back.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computersCpus, computersDevices } from '../src/lib/computers/config.ts';

describe('computersDevices', () => {
  it('asks for guest Vulkan only where WebGPU exists', () => {
    assert.equal(computersDevices({ webgl2: true, webgpu: false }, '').vk, false);
    assert.equal(computersDevices({ webgl2: true, webgpu: true }, '').vk, true);
  });

  it('asks for guest GL only where WebGL2 exists', () => {
    assert.equal(computersDevices({ webgl2: false, webgpu: true }, '').gl, false);
    assert.equal(computersDevices({ webgl2: true, webgpu: false }, '').gl, true);
  });

  it('keeps virtio-gpu: it is the display without WebGL2', () => {
    assert.equal(computersDevices({ webgl2: false, webgpu: false }, '').gpu, true);
  });

  it('lets a user force devices on', () => {
    const devices = computersDevices({ webgl2: false, webgpu: false }, 'gl, vk');
    assert.equal(devices.gl, true);
    assert.equal(devices.vk, true);
    assert.equal(computersDevices({ webgl2: false, webgpu: false }, 'all').vk, true);
  });
});

describe('computersCpus', () => {
  const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:164.0) Gecko/20100101 Firefox/164.0';
  const chrome = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

  it('asks for 2 CPUs in Firefox and 4 elsewhere', () => {
    assert.equal(computersCpus(firefox, 16), 2);
    assert.equal(computersCpus(chrome, 16), 4);
  });

  it('never asks for more CPUs than the host has', () => {
    assert.equal(computersCpus(chrome, 2), 2);
    assert.equal(computersCpus(firefox, 1), 1);
  });

  it('keeps the default without navigator data', () => {
    assert.equal(computersCpus('', 0), 4);
  });
});
