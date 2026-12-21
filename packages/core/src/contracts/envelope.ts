import { z } from "zod";
import { CONTRACT_SCHEMA_VERSION, contractKinds, contractSchemas, type ContractKind } from "./schemas";

/** A field-level validation problem, addressed by dotted path inside the contract data. */
export interface FieldError {
  path: string;
  message: string;
}

export class ContractValidationError extends Error {
  constructor(readonly fieldErrors: FieldError[]) {
    super(`Contract is invalid: ${fieldErrors.map((error) => `${error.path || "(root)"}: ${error.message}`).join("; ")}`);
    this.name = "ContractValidationError";
  }
}

export function toFieldErrors(error: z.ZodError, prefix = ""): FieldError[] {
  return error.issues.map((issue) => ({
    path: [prefix, ...issue.path.map(String)].filter(Boolean).join("."),
    message: issue.message,
  }));
}

/** Parse contract data for a kind, throwing field-level errors. Returns the data with defaults applied. */
export function parseContractData<K extends ContractKind>(kind: K, data: unknown): z.infer<(typeof contractSchemas)[K]> {
  const parsed = contractSchemas[kind].safeParse(data);
  if (!parsed.success) throw new ContractValidationError(toFieldErrors(parsed.error));
  return parsed.data as z.infer<(typeof contractSchemas)[K]>;
}

/** Versions are stored in a Postgres integer column. */
export const MAX_CONTRACT_VERSION = 2_147_483_647;

/** The portable form of one contract version, used for JSON export and import. */
export const contractEnvelopeSchema = z
  .object({
    kind: z.enum(contractKinds),
    id: z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase()),
    version: z.number().int().positive().max(MAX_CONTRACT_VERSION),
    schemaVersion: z.literal(CONTRACT_SCHEMA_VERSION),
    data: z.record(z.unknown()),
  })
  .strict();

export type ContractEnvelope = z.infer<typeof contractEnvelopeSchema>;

/** JSON with object keys sorted at every level, two-space indent, and a trailing newline. */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** Canonical JSON for one contract version. Data is normalized (defaults applied) first, so import then export is stable. */
export function exportContract(envelope: ContractEnvelope): string {
  const parsed = contractEnvelopeSchema.parse(envelope);
  return canonicalJson({ ...parsed, data: parseContractData(parsed.kind, parsed.data) });
}

/** Parse an exported contract, validating both the envelope and the data for its kind. */
export function importContract(json: string): ContractEnvelope {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ContractValidationError([{ path: "", message: "Not valid JSON" }]);
  }
  const envelope = contractEnvelopeSchema.safeParse(raw);
  if (!envelope.success) throw new ContractValidationError(toFieldErrors(envelope.error));
  const data = parseContractData(envelope.data.kind, envelope.data.data);
  return { ...envelope.data, data: data as Record<string, unknown> };
}
