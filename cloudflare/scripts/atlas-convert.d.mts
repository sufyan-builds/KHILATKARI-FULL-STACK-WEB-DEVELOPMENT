export function parseExport(text: string): any[];
export function convert(source: { categories: any[]; products: any[]; appointments: any[]; homepage: any[] }): {
  sql: string; counts: Record<string, number>; warnings: string[]; blockers: string[];
};
