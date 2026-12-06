interface VertexAttributeEntry {
  name: string;
  slot: number;
  shaderLocation: number;
  itemSize: number;
  buffer: number;
  layout: GPUVertexBufferLayout;
}
const im: Map<string, VertexAttributeEntry> = new Map();
im.set("position", {
  name: "position",
  slot: 0,
  shaderLocation: 0,
  itemSize: 3,
  buffer: 0,
  layout: {} as GPUVertexBufferLayout,
});

im.set("normal", {
  name: "normal",
  slot: 1,
  shaderLocation: 1,
  itemSize: 3,
  buffer: 1,
  layout: {} as GPUVertexBufferLayout,
});

im.set("uv", {
  name: "uv",
  slot: 2,
  shaderLocation: 2,
  itemSize: 2,
  buffer: 2,
  layout: {} as GPUVertexBufferLayout,
});

console.log(Array.from(im.values()).sort((a, b) => a.slot - b.slot)); // 输出: ["position", "normal", "uv"]
