// Flaxia Computers: the boot defaults chosen from what the browser can back.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computersDevices } from '../src/lib/computers/config.ts';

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
