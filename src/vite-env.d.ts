/// <reference types="vite/client" />

// 将shader代码文件声明对应的模块以支持导入导出
declare module "*.wgsl?raw" {
  const shaderCode: string;
  export default shaderCode;
}
