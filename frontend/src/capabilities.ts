import type { Capabilities } from "./typesV2";

/** Only a missing endpoint or an explicit v1-only advertisement identifies an old server.
 * An unavailable or malformed endpoint must not trigger a second write via the v1 API.
 */
export async function readCapabilities(read: () => Promise<unknown>): Promise<Capabilities | null> {
  let raw;
  try {
    raw = await read();
  } catch (error) {
    if ((error as { status?: number } | null)?.status === 404) return null;
    throw error;
  }
  const data = raw as Partial<Capabilities>;
  if (!Array.isArray(data?.protocol_versions) || !data.features || typeof data.features !== "object") {
    throw new Error("INVALID_CAPABILITIES");
  }
  if (!data.protocol_versions.includes(2)) {
    if (data.protocol_versions.includes(1)) return null;
    throw new Error("INVALID_CAPABILITIES");
  }
  const enabled = data.features;
  const results = enabled.results_v2 === true;
  const images = results && enabled.image_import === true;
  const selection = images && enabled.selection === true;
  const tables = selection && enabled.tables === true;
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
  return {
    protocol_versions: data.protocol_versions,
    features: {
      results_v2: results,
      export_v2: results && enabled.export_v2 === true,
      image_import: images,
      recognition: images && enabled.recognition === true,
      selection,
      tables,
      smart_v2: results && enabled.smart_v2 === true,
      batch_apply: tables && enabled.batch_apply === true,
    },
    formats: strings(data.formats),
    ocr_backends: strings(data.ocr_backends),
    local_ocr_ready: data.local_ocr_ready === true,
    limits: data.limits ?? {},
  };
}
