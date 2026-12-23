/**
 * An in-memory stand-in for the R2 bucket the messaging Worker binds as
 * ATTACHMENTS: the calls it makes, with R2's paging. `listsMetadata: false`
 * lists objects without their custom metadata, as R2 does when `include` is
 * not honoured, so the Worker's fallback to `head` is tested too.
 */
export class MemoryBucket {
  readonly objects = new Map<string, { bytes: Uint8Array; meta: Record<string, string> }>();
  puts = 0;
  heads = 0;

  constructor(private readonly options: { pageSize?: number; listsMetadata?: boolean } = {}) {}

  async put(key: string, value: Uint8Array, options?: { customMetadata?: Record<string, string> }) {
    this.puts++;
    this.objects.set(key, { bytes: new Uint8Array(value), meta: options?.customMetadata ?? {} });
    return {};
  }

  async get(key: string) {
    const found = this.objects.get(key);
    if (!found) return null;
    return { body: new Blob([found.bytes]).stream(), size: found.bytes.byteLength };
  }

  async head(key: string) {
    this.heads++;
    const found = this.objects.get(key);
    return found ? { key, size: found.bytes.byteLength, customMetadata: { ...found.meta } } : null;
  }

  async delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }

  lists = 0;
  /** The prefix of every listing asked for, in order. */
  readonly listedPrefixes: string[] = [];

  async list(options: { prefix?: string; cursor?: string; include?: string[]; limit?: number } = {}) {
    this.lists++;
    this.listedPrefixes.push(options.prefix ?? "");
    const pageSize = Math.min(options.limit ?? 1000, this.options.pageSize ?? 1000);
    const keys = [...this.objects.keys()].filter((key) => key.startsWith(options.prefix ?? "")).sort();
    // Like R2's, the cursor is a position in key order, not an offset.
    const start = options.cursor ? keys.findIndex((key) => key > options.cursor!) : 0;
    const slice = start < 0 ? [] : keys.slice(start, start + pageSize);
    const withMeta = this.options.listsMetadata !== false && options.include?.includes("customMetadata");
    const objects = slice.map((key) => ({
      key,
      size: this.objects.get(key)!.bytes.byteLength,
      ...(withMeta ? { customMetadata: { ...this.objects.get(key)!.meta } } : {}),
    }));
    const truncated = start >= 0 && start + pageSize < keys.length;
    return { objects, truncated, ...(truncated ? { cursor: slice[slice.length - 1] } : {}), delimitedPrefixes: [] };
  }
}
