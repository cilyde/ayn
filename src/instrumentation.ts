export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureData } = await import("./server/bootstrap");
  // Import in the background; requests wait for the same promise.
  void ensureData().catch((error) => console.error("Data import failed", error));
}
