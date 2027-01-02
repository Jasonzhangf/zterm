import {
  computeAtlasFocusUvCrop,
  resolveFocusCanvasBackend,
  type FocusCanvasBackend,
} from '../remote-window/focus-canvas-uv-crop';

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

export type FocusCanvasDrawable = HTMLVideoElement | HTMLCanvasElement;

export interface FocusCanvasGpuRenderer {
  readonly backend: FocusCanvasBackend | 'none';
  readonly isContextLost: () => boolean;
  readonly draw: (drawable: FocusCanvasDrawable, crop: FocusCanvasCropRect) => boolean;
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
// maps video/canvas row 0 (t = 0) to NDC y = +1 (top), matching 2D drawImage orientation.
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

function readDrawablePixelSize(drawable: FocusCanvasDrawable): { width: number; height: number } {
  const maybeVideo = drawable as Partial<HTMLVideoElement>;
  if (typeof maybeVideo.videoWidth === 'number' && typeof maybeVideo.videoHeight === 'number') {
    return { width: maybeVideo.videoWidth, height: maybeVideo.videoHeight };
  }
  const canvas = drawable as HTMLCanvasElement;
  return { width: canvas.width, height: canvas.height };
}

function compileShader(gl: WebGLContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function initGlPipeline(gl: WebGLContext): GlPipelineState | null {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
  if (!vertexShader) return null;
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
  if (!fragmentShader) {
    gl.deleteShader(vertexShader);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  }
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  }
  const quadBuffer = gl.createBuffer();
  const texture = gl.createTexture();
  if (!quadBuffer || !texture) {
    if (quadBuffer) gl.deleteBuffer(quadBuffer);
    if (texture) gl.deleteTexture(texture);
    gl.deleteProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  }
  gl.useProgram(program);
  const posLocation = gl.getAttribLocation(program, 'a_quadPos');
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, FULL_VIEWPORT_QUAD, gl.STATIC_DRAW);
  if (posLocation >= 0) {
    gl.enableVertexAttribArray(posLocation);
    gl.vertexAttribPointer(posLocation, 2, gl.FLOAT, false, 0, 0);
  }
  const textureLocation = gl.getUniformLocation(program, 'u_texture');
  if (textureLocation !== null) {
    gl.uniform1i(textureLocation, 0);
  }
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
 * Zero-CPU-readback WebGL2/WebGL1 textured quad painter for video or canvas drawables.
 * Falls back to Canvas 2D `drawImage` only when WebGL contexts are unavailable on a fresh canvas.
 */
export function createDecodedGpuCanvasPainter(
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

  if (resolved === '2d') {
    let ctx2d: CanvasRenderingContext2D | null = acquire2DContext(canvas);
    return {
      backend: ctx2d ? '2d' : 'none',
      isContextLost: () => false,
      draw(drawable, crop) {
        if (!ctx2d || canvas.width <= 0 || canvas.height <= 0) return false;
        ctx2d.drawImage(
          drawable,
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
      },
      dispose() {
        ctx2d = null;
      },
    };
  }

  const gl = (webgl2 ?? webgl1)!;
  let pipeline = initGlPipeline(gl);
  let contextLost = false;
  let disposed = false;
  let lastViewportWidth = -1;
  let lastViewportHeight = -1;

  const isGlLost = (): boolean =>
    contextLost || (typeof gl.isContextLost === 'function' && gl.isContextLost());

  const handleContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    pipeline = null;
    lastViewportWidth = -1;
    lastViewportHeight = -1;
    resolveFocusCanvasBackend({
      webgl2Available: Boolean(webgl2),
      webgl1Available: Boolean(webgl1),
      contextLost: true,
    });
    options.onContextLost?.();
  };

  const handleContextRestored = () => {
    if (disposed) return;
    contextLost = false;
    lastViewportWidth = -1;
    lastViewportHeight = -1;
    pipeline = initGlPipeline(gl);
    options.onContextRestored?.();
  };

  canvas.addEventListener('webglcontextlost', handleContextLost);
  canvas.addEventListener('webglcontextrestored', handleContextRestored);

  return {
    backend: pipeline ? resolved : 'none',
    isContextLost: () => isGlLost(),
    draw(drawable, crop) {
      if (disposed || canvas.width <= 0 || canvas.height <= 0) {
        return false;
      }
      if (isGlLost()) {
        if (!contextLost) {
          contextLost = true;
          pipeline = null;
          lastViewportWidth = -1;
          lastViewportHeight = -1;
          resolveFocusCanvasBackend({
            webgl2Available: Boolean(webgl2),
            webgl1Available: Boolean(webgl1),
            contextLost: true,
          });
          options.onContextLost?.();
        }
        return false;
      }
      if (!pipeline) {
        return false;
      }
      const { width, height } = readDrawablePixelSize(drawable);
      const uv = computeAtlasFocusUvCrop({
        videoWidth: width,
        videoHeight: height,
        cropX: crop.cropX,
        cropY: crop.cropY,
        cropW: crop.cropW,
        cropH: crop.cropH,
      });
      if (canvas.width !== lastViewportWidth || canvas.height !== lastViewportHeight) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        lastViewportWidth = canvas.width;
        lastViewportHeight = canvas.height;
      }
      gl.useProgram(pipeline.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, pipeline.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawable);
      if (pipeline.uvRectLocation !== null) {
        gl.uniform4f(pipeline.uvRectLocation, uv.u0, uv.v0, uv.u1, uv.v1);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      if (pipeline && !contextLost) {
        releaseGlPipeline(gl, pipeline);
      }
      pipeline = null;
      lastViewportWidth = -1;
      lastViewportHeight = -1;
    },
  };
}

export const createFocusCanvasGpuRenderer = createDecodedGpuCanvasPainter;
