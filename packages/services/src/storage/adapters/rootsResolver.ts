/**
 * 数据根解析：R1 = 家目录下的 .zcode（永远存在），R2 = 自定义数据存储路径下的 .zcode（仅当设置了且 ≠ 家目录）。
 * 路径来源由调用方注入（desktop host 传 homedir 与 getDataBaseDir），模块内不读环境变量。
 */
import { join, resolve } from "node:path";
import type { RootsResolverPort } from "../app/ports.js";
import { ZCODE_PRODUCT_FLAVOR, type StorageRootSpec } from "@zcode/shared";

export const ZCODE_DATA_DIR_NAME = ".zcode";

export function resolveStorageRoots(params: {
  homeDir: string;
  dataBaseDir: string;
}): StorageRootSpec[] {
  const home = resolve(params.homeDir);
  const dataBase = resolve(params.dataBaseDir);
  const hasCustomDataBaseDir = dataBase !== home;
  const roots: StorageRootSpec[] = [
    { id: "home", path: join(home, ZCODE_DATA_DIR_NAME), hasCustomDataBaseDir },
  ];
  if (hasCustomDataBaseDir) {
    roots.push({
      id: "dataBaseDir",
      path: join(dataBase, ZCODE_DATA_DIR_NAME),
      hasCustomDataBaseDir,
    });
  }
  return roots;
}

export function createStorageRootsResolver(params: {
  getHomeDir: () => string;
  getDataBaseDir: () => string;
}): RootsResolverPort {
  return {
    resolveRoots: async () => {
      // Redbox 的固定根不是普通版的第二个可清理目录；不能顺带枚举真实 HOME/.zcode。
      const dataBaseDir = params.getDataBaseDir();
      const homeDir = ZCODE_PRODUCT_FLAVOR === "redbox" ? dataBaseDir : params.getHomeDir();
      return resolveStorageRoots({ homeDir, dataBaseDir });
    },
  };
}
