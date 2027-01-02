// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createFocusCanvasGpuRenderer } from './focus-canvas-gpu-renderer';

function createMockWebGlContext(options?: { compileOk?: boolean; linkOk?: boolean }) {
  const compileOk = options?.compileOk ?? true;
  const linkOk = options?.linkOk ?? true;
  const shader = { kind: 'shader' } as unknown as WebGLShader;
  const program = { kind: 'program' } as unknown as WebGLProgram;
  const buffer = { kind: 'buffer' } as unknown as WebGLBuffer;
  const texture = { kind: 'texture' } as unknown as WebGLTexture;
  const uvLoc = { name: 'u_uvRect' } as unknown as WebGLUniformLocation;
  const texLoc = { name: 'u_texture' } as unknown as WebGLUniformLocation;

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TRIANGLES: 0x0004,
    createShader: vi.fn(() => shader),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => compileOk),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => program),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => linkOk),
    deleteProgram: vi.fn(),
    useProgram: vi.fn(),
    createBuffer: vi.fn(() => buffer),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    deleteBuffer: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    getUniformLocation: vi.fn((_p: WebGLProgram, name: string) => (name === 'u_uvRect' ? uvLoc : texLoc)),
    uniform1i: vi.fn(),
    uniform4f: vi.fn(),
    pixelStorei: vi.fn(),
    createTexture: vi.fn(() => texture),
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    deleteTexture: vi.fn(),
    viewport: vi.fn(),
    drawArrays: vi.fn(),
  };
  return gl;
}

function createVideo(videoWidth = 1920, videoHeight = 1080): HTMLVideoElement {
  const video = document.createElement('video');
  Object.defineProperties(video, {
    videoWidth: { value: videoWidth, configurable: true },
    videoHeight: { value: videoHeight, configurable: true },
  });
  return video;
}

describe('createFocusCanvasGpuRenderer', () => {
  it('prefers webgl2, uploads video texture without flipY, draws cropped UV quad, and disposes GL resources', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 540;
    const gl = createMockWebGlContext();
    canvas.getContext = vi.fn((id: string) => (id === 'webgl2' ? gl : null)) as unknown as HTMLCanvasElement['getContext'];

    const renderer = createFocusCanvasGpuRenderer(canvas);
    expect(renderer.backend).toBe('webgl2');
    expect(renderer.isContextLost()).toBe(false);
    expect(canvas.getContext).toHaveBeenCalledWith('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
      desynchronized: true,
    });
    expect(gl.pixelStorei).toHaveBeenCalledWith(gl.UNPACK_FLIP_Y_WEBGL, false);
    expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const video = createVideo(1920, 1080);
    expect(renderer.draw(video, { cropX: 960, cropY: 0, cropW: 960, cropH: 540 })).toBe(true);
    expect(gl.viewport).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(gl.texImage2D).toHaveBeenCalledWith(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      video,
    );
    expect(gl.uniform4f).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'u_uvRect' }),
      0.5,
      0,
      1,
      0.5,
    );
    expect(gl.drawArrays).toHaveBeenCalledWith(gl.TRIANGLES, 0, 6);

    // Same dimensions skip redundant viewport calls; resize updates viewport.
    renderer.draw(video, { cropX: 0, cropY: 0, cropW: 960, cropH: 540 });
    expect(gl.viewport).toHaveBeenCalledTimes(1);
    canvas.width = 640;
    canvas.height = 360;
    renderer.draw(video, { cropX: 0, cropY: 0, cropW: 960, cropH: 540 });
    expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 640, 360);

    renderer.dispose();
    expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(1);
    expect(gl.deleteProgram).toHaveBeenCalledTimes(1);
    expect(gl.deleteShader).toHaveBeenCalledTimes(2);
    expect(renderer.draw(video, { cropX: 0, cropY: 0, cropW: 960, cropH: 540 })).toBe(false);
  });

  it('falls back to webgl1 when webgl2 returns null', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const gl = createMockWebGlContext();
    canvas.getContext = vi.fn((id: string) => (id === 'webgl' ? gl : null)) as unknown as HTMLCanvasElement['getContext'];

    const renderer = createFocusCanvasGpuRenderer(canvas);
    expect(renderer.backend).toBe('webgl1');
    expect(renderer.draw(createVideo(800, 600), { cropX: 0, cropY: 0, cropW: 800, cropH: 600 })).toBe(true);
    expect(gl.drawArrays).toHaveBeenCalledWith(gl.TRIANGLES, 0, 6);
    renderer.dispose();
  });

  it('falls back to 2d when WebGL contexts are unavailable on a fresh canvas', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const ctx2d = { drawImage: vi.fn() };
    canvas.getContext = vi.fn((id: string) => (id === '2d' ? ctx2d : null)) as unknown as HTMLCanvasElement['getContext'];

    const renderer = createFocusCanvasGpuRenderer(canvas);
    expect(renderer.backend).toBe('2d');
    const video = createVideo(1920, 1080);
    expect(renderer.draw(video, { cropX: 560, cropY: 324, cropW: 800, cropH: 600 })).toBe(true);
    expect(ctx2d.drawImage).toHaveBeenCalledWith(video, 560, 324, 800, 600, 0, 0, 800, 600);
    renderer.dispose();
  });

  it('prevents default on webglcontextlost, skips drawing without calling getContext(2d), and recovers on webglcontextrestored', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const gl = createMockWebGlContext();
    const getContext = vi.fn((id: string) => (id === 'webgl2' ? gl : null));
    canvas.getContext = getContext as unknown as HTMLCanvasElement['getContext'];
    const onContextLost = vi.fn();
    const onContextRestored = vi.fn();

    const renderer = createFocusCanvasGpuRenderer(canvas, { onContextLost, onContextRestored });
    const video = createVideo(1600, 900);

    const lostEvent = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(lostEvent);
    expect(lostEvent.defaultPrevented).toBe(true);
    expect(renderer.isContextLost()).toBe(true);
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(renderer.draw(video, { cropX: 0, cropY: 0, cropW: 800, cropH: 450 })).toBe(false);
    expect(gl.drawArrays).not.toHaveBeenCalled();
    expect(getContext.mock.calls.some(([id]) => id === '2d')).toBe(false);

    // Calling dispose while lost must not delete already-invalidated GL objects.
    const restoredEvent = new Event('webglcontextrestored');
    canvas.dispatchEvent(restoredEvent);
    expect(renderer.isContextLost()).toBe(false);
    expect(onContextRestored).toHaveBeenCalledTimes(1);
    expect(renderer.draw(video, { cropX: 0, cropY: 0, cropW: 800, cropH: 450 })).toBe(true);
    expect(gl.drawArrays).toHaveBeenCalledTimes(1);

    renderer.dispose();
    // Listeners removed after dispose.
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    expect(onContextLost).toHaveBeenCalledTimes(1);
  });

  it('skips GL deletion on dispose when context is currently lost and cleans up listeners', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    const gl = createMockWebGlContext();
    canvas.getContext = vi.fn((id: string) => (id === 'webgl2' ? gl : null)) as unknown as HTMLCanvasElement['getContext'];
    const renderer = createFocusCanvasGpuRenderer(canvas);
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    renderer.dispose();
    expect(gl.deleteTexture).not.toHaveBeenCalled();
    expect(gl.deleteBuffer).not.toHaveBeenCalled();
    expect(gl.deleteProgram).not.toHaveBeenCalled();
  });

  it('returns backend none and releases shaders when program linking fails', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    const gl = createMockWebGlContext({ linkOk: false });
    const getContext = vi.fn((id: string) => (id === 'webgl2' ? gl : null));
    canvas.getContext = getContext as unknown as HTMLCanvasElement['getContext'];
    const renderer = createFocusCanvasGpuRenderer(canvas);
    expect(renderer.backend).toBe('none');
    expect(gl.deleteProgram).toHaveBeenCalledTimes(1);
    expect(gl.deleteShader).toHaveBeenCalledTimes(2);
    expect(getContext.mock.calls.some(([id]) => id === '2d')).toBe(false);
    expect(renderer.draw(createVideo(400, 300), { cropX: 0, cropY: 0, cropW: 400, cropH: 300 })).toBe(false);
    renderer.dispose();
  });

  it('detects silent gl.isContextLost() without webglcontextlost event and notifies onContextLost once', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    let lost = false;
    const gl = {
      ...createMockWebGlContext(),
      isContextLost: vi.fn(() => lost),
    };
    canvas.getContext = vi.fn((id: string) => (id === 'webgl2' ? gl : null)) as unknown as HTMLCanvasElement['getContext'];
    const onContextLost = vi.fn();
    const renderer = createFocusCanvasGpuRenderer(canvas, { onContextLost });
    const video = createVideo(1600, 900);

    expect(renderer.isContextLost()).toBe(false);
    expect(renderer.draw(video, { cropX: 0, cropY: 0, cropW: 800, cropH: 450 })).toBe(true);

    lost = true;
    expect(renderer.isContextLost()).toBe(true);
    expect(renderer.draw(video, { cropX: 0, cropY: 0, cropW: 800, cropH: 450 })).toBe(false);
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(renderer.draw(video, { cropX: 0, cropY: 0, cropW: 800, cropH: 450 })).toBe(false);
    expect(onContextLost).toHaveBeenCalledTimes(1);

    renderer.dispose();
    expect(gl.deleteTexture).not.toHaveBeenCalled();
  });
});
