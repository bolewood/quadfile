// Test only: a private bucket in memory. Every call is added to `steps`, and each
// field can be changed to make Storage misbehave.
import { HTML_PRIVATE_BUCKET } from "./html_private_storage.ts";

const failure = { data: null, error: { message: "PRIVATE", statusCode: "500" } };

export function privateStorage(steps: string[] = []) {
  const fake = {
    objects: new Map<string, Uint8Array>(),
    types: [] as string[],
    pieceSize: 64 * 1024,
    cancelled: false,
    bucket: (): Promise<unknown> => Promise.resolve({ data: { id: HTML_PRIVATE_BUCKET, public: false }, error: null }),
    // What the upload answers, after it has taken effect.
    uploadReply: (created: boolean): Promise<unknown> =>
      Promise.resolve(created ? { data: {}, error: null } : { data: null, error: { message: "PRIVATE", statusCode: "409" } }),
    // Changes a download's stream; null means that the download fails.
    stream: (body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> | null => body,
    getBucket: (id: string) => (steps.push(`bucket ${id}`), fake.bucket()),
    from: () => ({
      upload: (path: string, bytes: Uint8Array, o: { contentType: string; upsert: boolean }) => {
        steps.push(`private upload upsert=${o.upsert}`);
        const created = !fake.objects.has(path);
        if (created) {
          fake.objects.set(path, bytes.slice());
          fake.types.push(o.contentType);
        }
        return fake.uploadReply(created);
      },
      download: (path: string) => ({
        asStream: () => {
          steps.push("private download");
          const bytes = fake.objects.get(path);
          if (!bytes) return Promise.resolve(failure);
          let at = 0;
          const data = fake.stream(new ReadableStream<Uint8Array>({
            pull: (c) => {
              if (at >= bytes.length) return c.close();
              c.enqueue(bytes.slice(at, at + fake.pieceSize));
              at += fake.pieceSize;
            },
            cancel: () => { fake.cancelled = true; },
          }));
          return Promise.resolve(data ? { data, error: null } : failure);
        },
      }),
    }),
  };
  return fake;
}
