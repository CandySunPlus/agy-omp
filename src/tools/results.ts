export type Match = { path: string; line: number; text: string };

export type FindHit = {
  rel: string;
  contentScore: number;
  nameScore?: number;
  linesSeen: number;
  truncated: boolean;
  ranges: { start: number; end: number; p: number; snippet: string }[];
};

type SearchPage = {
  pattern: string;
  scopePath: string;
  offset: number;
  limit: number;
  truncated: boolean;
  fileCount: number;
};

type OffsetPage = { next?: { offset: number } };
export type ToolDetails = {
  omp_find: {
    query: string;
    scopePath: string;
    hits: FindHit[];
    lexicalFallback: { rel: string; line: number; snippet: string }[];
    keywords: string[];
    threshold: number;
    coverage: "complete" | "partial" | "unavailable";
    timeout?: { verified: number; passages: number };
    stats: Record<string, number>;
    elapsedMs: number;
    truncated?: boolean;
    hint?: string;
  };
  omp_read: {
    path: string; start: number; end: number; totalLines: number; truncated: boolean;
    next?: { start: number; column?: number };
  };
  omp_grep: SearchPage & OffsetPage & { caseSensitive: boolean; matches: Match[]; context: Match[]; matchCount: number; hint?: string };
  omp_glob: SearchPage & OffsetPage & { files: string[] };
  omp_ast_grep: OffsetPage & { pattern: string; matches: Match[]; truncated: boolean; hint?: string };
  omp_lsp: OffsetPage & { operation: string; path: string; truncated?: boolean };
};

export type ToolName = keyof ToolDetails;

const names = {
  omp_find: true, omp_read: true, omp_grep: true, omp_glob: true, omp_ast_grep: true, omp_lsp: true,
} satisfies Record<ToolName, true>;

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(names, name);
}
