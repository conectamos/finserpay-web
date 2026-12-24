import { randomUUID } from "node:crypto";
import { readFile, open, realpath, rename, unlink, lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { applyClaimCommand, createRegistry, validateRegistry, type ClaimCommand, type ClaimSeed } from "./fianza-registry";
import { checkClaimPortfolioCross } from "./fianza-registry-cross";

const MAX_FILE_BYTES = 8_000_000;

export class RegistryBusy extends Error {}
export class RegistryConflict extends Error {}
export class RegistryInputError extends Error {}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

async function readLocalFile(path: string): Promise<unknown> {
  const info = await lstat(path);
  if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error("Archivo de registro inválido.");
  return JSON.parse(await readFile(path, "utf8"));
}

// The configured directory always belongs to the current worktree. Callers
// supply the directory explicitly when using synthetic fixtures in tests.
export function localRegistryDir() {
  return resolve(process.cwd(), "tmp", "reclamaciones-afianzamos");
}

function localPathMatches(actual: string, expected: string) {
  return process.platform === "win32" ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
}

export function registryFile(directory: string) {
  const base = resolve(directory);
  const lockPath = join(base, "registry.lock");
  const statePath = join(base, "registry.json");
  async function checkDirectory() {
    if (!localPathMatches(await realpath(base), base)) throw new Error("Para el registro usa la carpeta local del proyecto.");
  }
  async function exclusive<T>(run: () => Promise<T>): Promise<T> {
    await checkDirectory();
    let lock;
    try {
      lock = await open(lockPath, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new RegistryBusy("El registro está ocupado. Recarga y vuelve a intentarlo.");
      }
      throw error;
    }
    try {
      await lock.writeFile(String(process.pid));
      return await run();
    } finally {
      await lock.close();
      await unlink(lockPath);
    }
  }
  async function persist(value: ReturnType<typeof validateRegistry>) {
    const content = JSON.stringify(value, null, 2) + "\n";
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error("El registro supera el tamaño local.");
    const temp = join(base, "registry-" + randomUUID() + ".tmp");
    const output = await open(temp, "wx", 0o600);
    try {
      try {
        await output.writeFile(content, "utf8");
        await output.sync();
      } finally {
        await output.close();
      }
      await rename(temp, statePath);
    } finally {
      await unlink(temp).catch(error => {
        if (!missing(error)) throw error;
      });
    }
  }
  async function read() {
    await checkDirectory();
    return validateRegistry(await readLocalFile(statePath));
  }
  return {
    read,
    async readCross(existing?: ReturnType<typeof validateRegistry>) {
      await checkDirectory();
      try {
        const cross = await readLocalFile(join(base, "cartera-cross.json"));
        const registry = existing ?? await read();
        return checkClaimPortfolioCross(cross, registry.batch.id, registry.batch.lines.map(row => row.credit));
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    initialize(actor: string) {
      return exclusive(async () => {
        try {
          return await read();
        } catch (error) {
          if (!missing(error)) throw error;
        }
        // The model checks every field when importing the file.
        const seed = await readLocalFile(join(base, "seed.json")) as ClaimSeed;
        const state = createRegistry(seed, actor, new Date().toISOString());
        await persist(state);
        return state;
      });
    },
    update(command: unknown, actor: string) {
      return exclusive(async () => {
        const current = await read();
        if (command && typeof command === "object" && "expectedVersion" in command &&
            typeof command.expectedVersion === "number" && command.expectedVersion !== current.version) {
          throw new RegistryConflict("Otro registro cambió el lote. Recarga antes de guardar.");
        }
        let next;
        try {
          next = applyClaimCommand(current, command as ClaimCommand, actor, new Date().toISOString());
        } catch (error) {
          throw new RegistryInputError(error instanceof Error ? error.message : "Revisa los datos de la reclamación.");
        }
        if (next.version !== current.version) await persist(next);
        return next;
      });
    },
  };
}
