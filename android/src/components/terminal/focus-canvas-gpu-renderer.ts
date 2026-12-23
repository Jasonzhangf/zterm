// @policy-table
import {
  computeAtlasFocusUvCrop,
  resolveFocusCanvasBackend,
  type FocusCanvasBackend,
} from '@zterm/shared';

export interface FocusCanvasCropRect {
  readonly cropX: number;
  readonly cropY: number;
  readonly cropW: number;
  readonly cropH: number;
}

export interface FocusCanvasGpuRendererOptions {
  readonly onContextLost?: () => void;
  readonly onContextRestored?: () => void;
}

export interface FocusCanvasGpuRenderer {
  readonly backend: FocusCanvasBackend | 'none';
  readonly isContextLost: () => boolean;
  readonly draw: (video: HTMLVideoElement, crop: FocusCanvasCropRect) => boolean;
  readonly dispose: () => void;
}

const WEBGL_CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
  desynchronized: true,
};

// Quad positions in [0, 1] x [0, 1] with top-left origin so UNPACK_FLIP_Y_WEBGL = false
// maps video row 0 (t = 0) to NDC y = +1 (top), matching 2D drawImage orientation.
const FULL_VIEWPORT_QUAD = new Float32Array([
  0, 0,
  1, 0,
  0, 1,
  0, 1,
  1, 0,
  1, 1,
]);

const VERTEX_SHADER_SOURCE = [
  'attribute vec2 a_quadPos;',
  'uniform vec4 u_uvRect;',
  'varying vec2 v_texCoord;',
  'void main() {',
  '  vec2 clipPos = vec2(a_quadPos.x * 2.0 - 1.0, 1.0 - a_quadPos.y * 2.0);',
  '  gl_Position = vec4(clipPos, 0.0, 1.0);',
  '  v_texCoord = mix(u_uvRect.xy, u_uvRect.zw, a_quadPos);',
  '}',
].join('\n');

const FRAGMENT_SHADER_SOURCE = [
  'precision mediump float;',
  'uniform sampler2D u_texture;',
  'varying vec2 v_texCoord;',
  'void main() {',
  '  gl_FragColor = texture2D(u_texture, v_texCoord);',
  '}',
].join('\n');

type WebGLContext = WebGL2RenderingContext | WebGLRenderingContext;

interface GlPipelineState {
  program: WebGLProgram;
  vertexShader: WebGLShader;
  fragmentShader: WebGLShader;
  quadBuffer: WebGLBuffer;
  texture: WebGLTexture;
  uvRectLocation: WebGLUniformLocation | null;
}

function compileShader(gl: WebGLContext, type: number, source: string): WebGLShader | null {
const shader = gl.createShader(type);
return (!shader) ? (() => { return null; })() : (() => {
gl.shaderSource(shader, source);
gl.compileShader(shader);
return (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) ? (() => {
    gl.deleteShader(shader);
    return null;
  })() : (() => {
return shader;
})();
})();
}

function initGlPipeline(gl: WebGLContext): GlPipelineState | null {
const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
return (!vertexShader) ? (() => { return null; })() : (() => {
const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
return (!fragmentShader) ? (() => {
    gl.deleteShader(vertexShader);
    return null;
  })() : (() => {
const program = gl.createProgram();
return (!program) ? (() => {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  })() : (() => {
gl.attachShader(program, vertexShader);
gl.attachShader(program, fragmentShader);
gl.linkProgram(program);
return (!gl.getProgramParameter(program, gl.LINK_STATUS)) ? (() => {
    gl.deleteProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  })() : (() => {
const quadBuffer = gl.createBuffer();
const texture = gl.createTexture();
return (!quadBuffer || !texture) ? (() => {
    ((quadBuffer) ? (() => { gl.deleteBuffer(quadBuffer); })() : undefined);
    ((texture) ? (() => { gl.deleteTexture(texture); })() : undefined);
    gl.deleteProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  })() : (() => {
gl.useProgram(program);
const posLocation = gl.getAttribLocation(program, 'a_quadPos');
gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
gl.bufferData(gl.ARRAY_BUFFER, FULL_VIEWPORT_QUAD, gl.STATIC_DRAW);
((posLocation >= 0) ? (() => {
    gl.enableVertexAttribArray(posLocation);
    gl.vertexAttribPointer(posLocation, 2, gl.FLOAT, false, 0, 0);
  })() : undefined);
const textureLocation = gl.getUniformLocation(program, 'u_texture');
((textureLocation !== null) ? (() => {
    gl.uniform1i(textureLocation, 0);
  })() : undefined);
const uvRectLocation = gl.getUniformLocation(program, 'u_uvRect');
gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
gl.activeTexture(gl.TEXTURE0);
gl.bindTexture(gl.TEXTURE_2D, texture);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
return {
    program,
    vertexShader,
    fragmentShader,
    quadBuffer,
    texture,
    uvRectLocation,
  };
})();
})();
})();
})();
})();
}

function releaseGlPipeline(gl: WebGLContext, pipeline: GlPipelineState): void {
  gl.deleteTexture(pipeline.texture);
  gl.deleteBuffer(pipeline.quadBuffer);
  gl.deleteProgram(pipeline.program);
  gl.deleteShader(pipeline.vertexShader);
  gl.deleteShader(pipeline.fragmentShader);
}

function isWebGLContext(value: unknown): value is WebGLContext {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof (value as Partial<WebGLContext>).createShader === 'function'
    && typeof (value as Partial<WebGLContext>).texImage2D === 'function',
  );
}

function acquire2DContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext('2d', { alpha: false, desynchronized: true })
    ?? canvas.getContext('2d', { alpha: false })
    ?? canvas.getContext('2d');
}

/**
 * Zero-CPU-readback WebGL2/WebGL1 textured quad renderer for the focus display canvas.
 * Falls back to Canvas 2D `drawImage` only when WebGL contexts are unavailable on a fresh canvas.
 */
export function createFocusCanvasGpuRenderer(
  canvas: HTMLCanvasElement,
  options: FocusCanvasGpuRendererOptions = {},
): FocusCanvasGpuRenderer {
const rawWebgl2 = canvas.getContext('webgl2', WEBGL_CONTEXT_ATTRIBUTES);
const webgl2 = isWebGLContext(rawWebgl2) ? rawWebgl2 : null;
const rawWebgl1 = webgl2 ? null : canvas.getContext('webgl', WEBGL_CONTEXT_ATTRIBUTES);
const webgl1 = isWebGLContext(rawWebgl1) ? rawWebgl1 : null;
const resolved = resolveFocusCanvasBackend({
    webgl2Available: Boolean(webgl2),
    webgl1Available: Boolean(webgl1),
    contextLost: false,
  });
return (resolved === '2d') ? (() => {
    let ctx2d: CanvasRenderingContext2D | null = acquire2DContext(canvas);
    return {
      backend: ctx2d ? '2d' : 'none',
      isContextLost: () => false,
      draw(video, crop) {
return (!ctx2d || canvas.width <= 0 || canvas.height <= 0) ? (() => { return false; })() : (() => {
ctx2d.drawImage(
          video,
          crop.cropX,
          crop.cropY,
          crop.cropW,
          crop.cropH,
          0,
          0,
          canvas.width,
          canvas.height,
        );
return true;
})();
},
      dispose() {
        ctx2d = null;
      },
    };
  })() : (() => {
const gl: WebGLContext = (resolved === 'webgl2' ? webgl2 : webgl1)!;
let pipeline: GlPipelineState | null = initGlPipeline(gl);
let contextLost = false;
let disposed = false;
let lastViewportWidth = -1;
let lastViewportHeight = -1;
const handleContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    // GPU objects are already invalidated by the browser when context is lost.
    pipeline = null;
    lastViewportWidth = -1;
    lastViewportHeight = -1;
    // Evaluate table-driven backend policy for lost context state without calling getContext('2d')
    // on a canvas permanently bound to WebGL.
    resolveFocusCanvasBackend({
      webgl2Available: Boolean(webgl2),
      webgl1Available: Boolean(webgl1),
      contextLost: true,
    });
    options.onContextLost?.();
  };
const handleContextRestored = () => {
return (disposed) ? (() => { return; })() : (() => {
contextLost = false;
lastViewportWidth = -1;
lastViewportHeight = -1;
pipeline = initGlPipeline(gl);
options.onContextRestored?.();
})();
};
canvas.addEventListener('webglcontextlost', handleContextLost);
canvas.addEventListener('webglcontextrestored', handleContextRestored);
return {
    backend: pipeline ? resolved : 'none',
    isContextLost: () => contextLost,
    draw(video, crop) {
return (disposed || contextLost || !pipeline || canvas.width <= 0 || canvas.height <= 0) ? (() => {
        return false;
      })() : (() => {
const uv = computeAtlasFocusUvCrop({
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        cropX: crop.cropX,
        cropY: crop.cropY,
        cropW: crop.cropW,
        cropH: crop.cropH,
      });
((canvas.width !== lastViewportWidth || canvas.height !== lastViewportHeight) ? (() => {
        gl.viewport(0, 0, canvas.width, canvas.height);
        lastViewportWidth = canvas.width;
        lastViewportHeight = canvas.height;
      })() : undefined);
gl.useProgram(pipeline.program);
gl.activeTexture(gl.TEXTURE0);
gl.bindTexture(gl.TEXTURE_2D, pipeline.texture);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
((pipeline.uvRectLocation !== null) ? (() => {
        gl.uniform4f(pipeline.uvRectLocation, uv.u0, uv.v0, uv.u1, uv.v1);
      })() : undefined);
gl.drawArrays(gl.TRIANGLES, 0, 6);
return true;
})();
},
    dispose() {
return (disposed) ? (() => { return; })() : (() => {
disposed = true;
canvas.removeEventListener('webglcontextlost', handleContextLost);
canvas.removeEventListener('webglcontextrestored', handleContextRestored);
((pipeline && !contextLost) ? (() => {
        releaseGlPipeline(gl, pipeline);
      })() : undefined);
pipeline = null;
lastViewportWidth = -1;
lastViewportHeight = -1;
})();
},
  };
})();
}
