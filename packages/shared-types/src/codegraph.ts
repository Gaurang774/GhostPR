/**
 * codegraph.ts — Optional read-only CodeGraph (.codegraph/codegraph.db) reader
 *
 * Uses Node's built-in `node:sqlite` (Node 22.5+ / 24+) dynamically so GhostPR
 * requires zero extra npm dependencies and silently returns [] whenever:
 *   - `.codegraph/codegraph.db` does not exist (e.g. cloud containers / unindexed repos)
 *   - `node:sqlite` is unavailable
 *   - the local index is locked or unreadable
 */

export type CodeGraphDirection = 'caller' | 'dependency';

export interface CodeGraphRelation {
  relatedFile: string;
  edgeKind: string;
  direction: CodeGraphDirection;
}

interface SqliteStatementLike {
  all: (...params: string[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
  prepare: (sql: string) => SqliteStatementLike;
  close: () => void;
}

const EDGE_PRIORITY: Record<string, number> = {
  calls: 5,
  instantiates: 4,
  navigates: 3,
  imports: 2,
  references: 1,
};

function normalizePath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return normalized.startsWith('/') ? normalized.slice(1) : normalized;
}

function buildLookupCandidates(normalizedFile: string): string[] {
  const candidates = new Set<string>([normalizedFile]);
  if (normalizedFile.endsWith('.ts')) {
    candidates.add(normalizedFile.slice(0, -3) + '.js');
  } else if (normalizedFile.endsWith('.js')) {
    candidates.add(normalizedFile.slice(0, -3) + '.ts');
  }
  return Array.from(candidates);
}

function preferSourceExtension(
  filePath: string,
  workspaceRoot: string,
  existsSync: (p: string) => boolean,
  joinPath: (...parts: string[]) => string
): string {
  if (filePath.endsWith('.d.ts')) {
    const tsPath = filePath.slice(0, -5) + '.ts';
    if (existsSync(joinPath(workspaceRoot, tsPath))) return tsPath;
  }
  if (filePath.endsWith('.js')) {
    const tsPath = filePath.slice(0, -3) + '.ts';
    if (existsSync(joinPath(workspaceRoot, tsPath))) return tsPath;
  }
  return filePath;
}

/**
 * Look up 1-hop related files (callers and/or dependencies) for `filePath`
 * from `<workspaceRoot>/.codegraph/codegraph.db`.
 */
export async function getRelatedFilesFromCodeGraph(
  workspaceRoot: string,
  filePath: string,
  options?: {
    directions?: CodeGraphDirection[];
    limit?: number;
  }
): Promise<CodeGraphRelation[]> {
  try {
    const fsMod = await import('node:fs' as string);
    const pathMod = await import('node:path' as string);
    const existsSync = fsSyncOrFail(fsMod.existsSync);
    const join = pathMod.join as (...parts: string[]) => string;

    const dbPath = join(workspaceRoot, '.codegraph', 'codegraph.db');
    if (!existsSync(dbPath)) {
      return [];
    }

    const sqliteMod = await import('node:sqlite' as string);
    const DatabaseSync = sqliteMod.DatabaseSync as new (
      path: string,
      opts: { readOnly: boolean }
    ) => SqliteDatabaseLike;

    const normalizedTarget = normalizePath(filePath);
    const candidates = buildLookupCandidates(normalizedTarget);
    const allowedDirs = new Set<CodeGraphDirection>(
      options?.directions ?? ['caller', 'dependency']
    );
    const limit = options?.limit ?? 12;

    const placeholders = candidates.map(() => '?').join(', ');
    const sql = `
      SELECT
        s.file_path AS src_file,
        t.file_path AS dst_file,
        e.kind AS edge_kind
      FROM edges e
      JOIN nodes s ON e.source = s.id
      JOIN nodes t ON e.target = t.id
      WHERE s.file_path != t.file_path
        AND e.kind IN ('calls', 'imports', 'instantiates', 'references', 'navigates')
        AND (s.file_path IN (${placeholders}) OR t.file_path IN (${placeholders}))
    `;

    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const candidateSet = new Set(candidates);
      const rawRows = db.prepare(sql).all(...candidates, ...candidates);

      const bestByFile = new Map<string, CodeGraphRelation>();

      for (const row of rawRows) {
        const src = String(row['src_file'] ?? '');
        const dst = String(row['dst_file'] ?? '');
        const edgeKind = String(row['edge_kind'] ?? 'references');

        const isOutgoing = candidateSet.has(src);
        const direction: CodeGraphDirection = isOutgoing ? 'dependency' : 'caller';
        if (!allowedDirs.has(direction)) continue;

        const rawRelated = isOutgoing ? dst : src;
        const relatedFile = preferSourceExtension(
          normalizePath(rawRelated),
          workspaceRoot,
          existsSync,
          join
        );

        if (!relatedFile || relatedFile === normalizedTarget) continue;

        const prev = bestByFile.get(relatedFile);
        const newScore = (direction === 'caller' ? 10 : 0) + (EDGE_PRIORITY[edgeKind] ?? 0);
        const prevScore = prev
          ? (prev.direction === 'caller' ? 10 : 0) + (EDGE_PRIORITY[prev.edgeKind] ?? 0)
          : -1;

        if (newScore > prevScore) {
          bestByFile.set(relatedFile, { relatedFile, edgeKind, direction });
        }
      }

      return Array.from(bestByFile.values())
        .sort((a, b) => {
          const sa = (a.direction === 'caller' ? 10 : 0) + (EDGE_PRIORITY[a.edgeKind] ?? 0);
          const sb = (b.direction === 'caller' ? 10 : 0) + (EDGE_PRIORITY[b.edgeKind] ?? 0);
          return sb - sa || a.relatedFile.localeCompare(b.relatedFile);
        })
        .slice(0, limit);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

function fsSyncOrFail(fn: unknown): (p: string) => boolean {
  if (typeof fn !== 'function') {
    throw new Error('fs.existsSync unavailable');
  }
  return fn as (p: string) => boolean;
}
