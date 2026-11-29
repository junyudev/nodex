// A minimal WebGL2 renderer for deformable textured grids with premultiplied alpha.

import type { Rectangle } from "./character";

function allocated<T>(resource: T | null): T {
  if (resource === null) throw new Error("Could not allocate a puppet WebGL resource");
  return resource;
}

const VERTEX = `#version 300 es
in vec2 a_position;
in vec2 a_uv;
uniform vec4 u_view; // xy: scale to clip space, zw: offset
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = vec4(a_position * u_view.xy + u_view.zw, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_texture;
uniform float u_alpha;
out vec4 color;
void main() {
  color = texture(u_texture, v_uv) * u_alpha;
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = allocated(gl.createShader(type));
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const error = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(error ?? "Could not compile the puppet shader");
  }
  return shader;
}

export function createRenderer(canvas: HTMLCanvasElement) {
  // Layer edges are soft alpha in the textures, so multisampling would buy nothing.
  const context = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    powerPreference: "low-power",
  });
  if (!context) throw new Error("WebGL2 is not available");
  const gl = context;

  const contextLoss = gl.getExtension("WEBGL_lose_context");
  const program = allocated(gl.createProgram());
  try {
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = compile(gl, kind, source);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) ?? "Could not link the puppet shaders");
    }
  } catch (error) {
    gl.deleteProgram(program);
    if (!gl.isContextLost()) contextLoss?.loseContext();
    throw error;
  }
  gl.useProgram(program);

  const uniforms = {
    view: gl.getUniformLocation(program, "u_view"),
    alpha: gl.getUniformLocation(program, "u_alpha"),
  };
  const attributes = {
    position: gl.getAttribLocation(program, "a_position"),
    uv: gl.getAttribLocation(program, "a_uv"),
  };
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");

  const buffers: WebGLBuffer[] = [];
  const arrays: WebGLVertexArrayObject[] = [];
  const textures: WebGLTexture[] = [];
  let stopped = false;
  let disposed = false;
  const onLost = () => {
    stopped = true;
  };
  canvas.addEventListener("webglcontextlost", onLost);

  function createBuffer() {
    const buffer = allocated(gl.createBuffer());
    buffers.push(buffer);
    return buffer;
  }

  function createTexture(source: TexImageSource, { mipmaps = true } = {}) {
    const texture = allocated(gl.createTexture());
    textures.push(texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    return texture;
  }

  function updateTexture(texture: WebGLTexture, source: TexImageSource) {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  /** A `columns` x `rows` grid of quads over a rectangle, with positions the caller rewrites. */
  function createGrid({ x, y, width, height }: Rectangle, columns: number, rows: number) {
    const count = (columns + 1) * (rows + 1);
    const rest = new Float32Array(count * 2);
    const uv = new Float32Array(count * 2);
    for (let r = 0, i = 0; r <= rows; r += 1) {
      for (let c = 0; c <= columns; c += 1, i += 2) {
        uv[i] = c / columns;
        uv[i + 1] = r / rows;
        rest[i] = x + uv[i] * width;
        rest[i + 1] = y + uv[i + 1] * height;
      }
    }
    const indices = new Uint16Array(columns * rows * 6);
    for (let r = 0, i = 0; r < rows; r += 1) {
      for (let c = 0; c < columns; c += 1) {
        const a = r * (columns + 1) + c;
        const b = a + columns + 1;
        indices.set([a, a + 1, b, a + 1, b + 1, b], i);
        i += 6;
      }
    }
    const vao = allocated(gl.createVertexArray());
    arrays.push(vao);
    gl.bindVertexArray(vao);
    const positionBuffer = createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, rest, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(attributes.position);
    gl.vertexAttribPointer(attributes.position, 2, gl.FLOAT, false, 0, 0);
    const uvBuffer = createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(attributes.uv);
    gl.vertexAttribPointer(attributes.uv, 2, gl.FLOAT, false, 0, 0);
    const indexBuffer = createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return {
      rest,
      positions: new Float32Array(rest),
      vao,
      positionBuffer,
      indexCount: indices.length,
    };
  }

  function drawGrid(grid: Grid, texture: WebGLTexture, alpha = 1) {
    if (alpha <= 0.001) return;
    gl.bindVertexArray(grid.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, grid.positionBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, grid.positions);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1f(uniforms.alpha, alpha);
    gl.drawElements(gl.TRIANGLES, grid.indexCount, gl.UNSIGNED_SHORT, 0);
  }

  /** Maps the world rectangle `view` onto the whole canvas and clears it. */
  function begin(view: Rectangle) {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);
    gl.uniform4f(
      uniforms.view,
      2 / view.width,
      -2 / view.height,
      -1 - (2 * view.x) / view.width,
      1 + (2 * view.y) / view.height,
    );
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopped = true;
    canvas.removeEventListener("webglcontextlost", onLost);
    if (gl.isContextLost()) return;
    for (const vao of arrays) gl.deleteVertexArray(vao);
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    for (const texture of textures) gl.deleteTexture(texture);
    gl.deleteProgram(program);
    contextLoss?.loseContext();
  }

  return {
    get stopped() {
      return stopped || gl.isContextLost();
    },
    createTexture,
    updateTexture,
    createGrid,
    drawGrid,
    begin,
    dispose,
  };
}

export type Grid = ReturnType<ReturnType<typeof createRenderer>["createGrid"]>;
