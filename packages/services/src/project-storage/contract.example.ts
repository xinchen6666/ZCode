/**
 * project-storage 标准调用示例：agent 靠模仿写代码，这里放的就是该模仿的那份。
 */
import type { DatabaseSync } from "node:sqlite";
import type { ProjectStorageContract } from "#src/project-storage/contract.js";
import type { applyProductStorageEnv } from "#src/project-storage/startup-entry.js";

/** 同一条处理链交给准备 Worker 和后续 CLI；不要把进程自己的环境对象传进去。 */
export function exampleSessionWorkerEnv(
  bind: typeof applyProductStorageEnv,
  commandEnv?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const child = { ...process.env, ...commandEnv };
  bind(child, true);
  return child;
}

export async function exampleProjectStorage(
  port: ProjectStorageContract,
  db: DatabaseSync,
  backupDirectory: string,
): Promise<void> {
  await port.migrate(db, { backupDirectories: [backupDirectory] });
}

export function exampleForkOwnership(port: ProjectStorageContract, db: DatabaseSync): void {
  port.repository(db).reserveCreatedTask({
    task: { workspacePath: "/project", taskId: "fork" },
    parentTaskId: "parent",
  });
}
