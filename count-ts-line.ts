// @ts-nocheck
import fs from "node:fs";
import path from "node:path";

// 需要直接跳过的目录名称列表
const IGNORE_DIRS: string[] = ["node_modules", "demo"];

/**
 * 递归获取指定目录下所有符合后缀的文件
 */
function getAllTsFiles(dirPath: string, arrayOfFiles: string[] = []): string[] {
  const files: string[] = fs.readdirSync(dirPath);

  files.forEach((file: string) => {
    const fullPath: string = path.join(dirPath, file);

    // 跳过指定目录（如 node_modules、demo）以及隐藏目录（如 .git）
    if (IGNORE_DIRS.includes(file) || file.startsWith(".")) {
      return;
    }

    if (fs.statSync(fullPath).isDirectory()) {
      getAllTsFiles(fullPath, arrayOfFiles);
    } else {
      // 匹配 .ts 文件，排除 .d.ts 声明文件
      if (file.endsWith(".ts") && !file.endsWith(".d.ts")) {
        arrayOfFiles.push(fullPath);
      } else if (file.endsWith(".wgsl")) {
        arrayOfFiles.push(fullPath);
      }
    }
  });

  return arrayOfFiles;
}

/**
 * 统计单个文件的有效代码行数
 *
 * @param filePath - 要统计的文件路径
 * @returns 有效代码行数  
 */
function countValidLines(filePath: string): number {
  const content: string = fs.readFileSync(filePath, "utf-8");
  const lines: string[] = content.split(/\r?\n/);
  let validLineCount: number = 0;

  for (const line of lines) {
    const trimmed: string = line.trim();

    // 1. 去除空行
    if (trimmed === "") {
      continue;
    }

    // 2. 去除以 /*, *, */, // 开头的注释行
    if (
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*") ||
      trimmed.startsWith("*") ||
      trimmed.startsWith("*/")
    ) {
      continue;
    }

    validLineCount++;
  }

  return validLineCount;
}

/**
 * 主执行函数
 */
function main(targetDir: string): void {
  const resolvedPath: string = path.resolve(targetDir);

  if (!fs.existsSync(resolvedPath)) {
    console.error(`错误: 找不到目录 "${resolvedPath}"`);
    process.exit(1);
  }

  console.log(`正在扫描目录: ${resolvedPath} ...\n`);
  const tsFiles: string[] = getAllTsFiles(resolvedPath);

  let totalLines: number = 0;

  tsFiles.forEach((file: string) => {
    const lines: number = countValidLines(file);
    totalLines += lines;
    console.log(`${path.relative(resolvedPath, file)}: ${lines} 行`);
  });

  console.log("\n========================================");
  console.log(`扫描文件总数: ${tsFiles.length} 个 `);
  console.log(`有效代码总行数: ${totalLines} 行`);
  console.log("========================================");
}

// 从命令行参数获取目录，默认统计当前目录 ('.')
const targetDirectory: string = process.argv[2] || ".";
main(targetDirectory);
