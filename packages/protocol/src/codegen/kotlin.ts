import {
  AUDIO_EXTENSIONS,
  AUTO_COMPACT_RATIO,
  BINARY_EXTENSIONS,
  CLOUD_SCRATCH_WORKSPACE,
  DEFAULT_CLOUD_API_URL,
  DEFAULT_THINKING_LEVEL,
  DEFAULT_WEB_APP_URL,
  IMAGE_VIEWER_EXTENSIONS,
  LOCAL_SCRATCH_WORKSPACE,
  MARKDOWN_EXTENSIONS,
  MAX_ATTACHMENT_SOURCE_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
  MAX_TEXT_FILE_BYTES,
  MODEL_CATALOG,
  PDF_EXTENSIONS,
  RASTER_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from "../constants.ts";
import { buildOpenApiDocument } from "../openapi.ts";

interface JsonSchemaObject {
  type?: string | string[];
  properties?: Record<string, JsonSchemaObject>;
  required?: string[];
  items?: JsonSchemaObject;
  enum?: string[];
  format?: string;
  nullable?: boolean;
  $ref?: string;
  anyOf?: JsonSchemaObject[];
  oneOf?: JsonSchemaObject[];
  allOf?: JsonSchemaObject[];
  discriminator?: { propertyName?: string };
  additionalProperties?: boolean | JsonSchemaObject;
  maximum?: number;
  default?: unknown;
}

interface OpenApiParam {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  schema: JsonSchemaObject;
}

interface OpenApiMedia {
  schema?: JsonSchemaObject;
}

interface OpenApiOperation {
  operationId?: string;
  security?: Array<Record<string, unknown>>;
  parameters?: OpenApiParam[];
  requestBody?: {
    required?: boolean;
    content?: Record<string, OpenApiMedia>;
  };
  responses?: Record<
    string,
    {
      content?: Record<string, OpenApiMedia>;
    }
  >;
}

interface OpenApiDocument {
  components?: { schemas?: Record<string, JsonSchemaObject> };
  paths?: Record<string, Record<string, OpenApiOperation>>;
}

function camelCase(name: string): string {
  const parts = name.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (parts.length === 0) return name;
  return (
    parts[0]!.charAt(0).toLowerCase() +
    parts[0]!.slice(1) +
    parts
      .slice(1)
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join("")
  );
}

function pascalCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");
}

function screamingSnakeCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
}

function refName(ref: string): string {
  return ref.split("/").pop() ?? "JsonElement";
}

function isPrimitiveEnum(schema?: JsonSchemaObject): boolean {
  return Boolean(schema?.enum && !schema.properties);
}

function isDiscriminatedUnionSchema(schema?: JsonSchemaObject): boolean {
  if (!schema?.oneOf || schema.oneOf.length === 0) return false;
  const key = schema.discriminator?.propertyName || "type";
  return schema.oneOf.every((variant) => {
    const typeProp = variant.properties?.[key];
    return Array.isArray(typeProp?.enum) && typeProp.enum.length === 1;
  });
}

function isNullableSchema(schema: JsonSchemaObject): boolean {
  if (schema.nullable) return true;
  if (Array.isArray(schema.type) && schema.type.includes("null")) return true;
  if (schema.anyOf?.some((s) => s.type === "null" || isNullableSchema(s))) return true;
  if (schema.allOf?.some((s) => isNullableSchema(s))) return true;
  return false;
}

function unwrapNullable(schema: JsonSchemaObject): JsonSchemaObject {
  if (schema.anyOf) {
    const nonNull = schema.anyOf.filter((s) => s.type !== "null");
    if (nonNull.length === 1) return unwrapNullable(nonNull[0]!);
  }
  if (schema.allOf) {
    const refPart = schema.allOf.find((s) => Boolean(s.$ref));
    if (refPart) return refPart;
    const nonNull = schema.allOf.filter((s) => s.type !== "null");
    if (nonNull.length === 1) return unwrapNullable(nonNull[0]!);
  }
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.filter((t) => t !== "null");
    if (nonNull.length === 1) return { ...schema, type: nonNull[0] };
  }
  return schema;
}

function formatDefaultLiteral(
  val: unknown,
  ktBaseType: string,
  allSchemas: Record<string, JsonSchemaObject>,
): string | undefined {
  if (val === undefined) return undefined;
  if (val === null) return "null";
  if (typeof val === "boolean") return String(val);
  if (typeof val === "string") {
    const enumSchema = allSchemas[ktBaseType];
    if (isPrimitiveEnum(enumSchema)) {
      return `${ktBaseType}.${screamingSnakeCase(val)}`;
    }
    return JSON.stringify(val);
  }
  if (typeof val === "number") {
    if (ktBaseType === "Int") return String(Math.trunc(val));
    if (ktBaseType === "Long") return `${Math.trunc(val)}L`;
    return String(val);
  }
  if (Array.isArray(val) && val.length === 0 && ktBaseType.startsWith("List<")) {
    return "emptyList()";
  }
  if (
    typeof val === "object" &&
    Object.keys(val as Record<string, unknown>).length === 0 &&
    ktBaseType.startsWith("Map<")
  ) {
    return "emptyMap()";
  }
  return undefined;
}

function mapJsonTypeToKotlin(
  schema: JsonSchemaObject,
  isRequired: boolean,
  allSchemas: Record<string, JsonSchemaObject>,
  preferInt = false,
): { ktBase: string; ktType: string; defaultVal?: string } {
  const explicitNullable = isNullableSchema(schema);
  const inner = unwrapNullable(schema);

  let ktBase = "JsonElement";
  if (inner.$ref) {
    const target = refName(inner.$ref);
    const targetSchema = allSchemas[target];
    if (isPrimitiveEnum(targetSchema) || isDiscriminatedUnionSchema(targetSchema)) {
      ktBase = target;
    } else {
      ktBase = `${target}Dto`;
    }
  } else if (inner.type === "string") {
    ktBase = "String";
  } else if (inner.type === "boolean") {
    ktBase = "Boolean";
  } else if (inner.type === "integer") {
    ktBase =
      preferInt && typeof inner.maximum === "number" && inner.maximum <= 2_147_483_647
        ? "Int"
        : "Long";
  } else if (inner.type === "number") {
    ktBase = "Double";
  } else if (inner.type === "array" && inner.items) {
    const itemType = mapJsonTypeToKotlin(inner.items, true, allSchemas).ktType;
    ktBase = `List<${itemType}>`;
  } else if (inner.type === "object" && inner.additionalProperties) {
    if (typeof inner.additionalProperties === "object") {
      const valType = mapJsonTypeToKotlin(
        inner.additionalProperties,
        true,
        allSchemas,
      ).ktType;
      ktBase = `Map<String, ${valType}>`;
    } else {
      ktBase = "JsonObject";
    }
  }

  const explicitDefault = formatDefaultLiteral(
    inner.default ?? schema.default,
    ktBase,
    allSchemas,
  );
  const nullable =
    explicitNullable || (!isRequired && explicitDefault === undefined);

  if (nullable) {
    return {
      ktBase,
      ktType: `${ktBase}?`,
      defaultVal: explicitDefault ?? "null",
    };
  }
  if (explicitDefault !== undefined) {
    return { ktBase, ktType: ktBase, defaultVal: explicitDefault };
  }
  if (ktBase.startsWith("List<")) {
    return { ktBase, ktType: ktBase, defaultVal: "emptyList()" };
  }
  if (ktBase.startsWith("Map<")) {
    return { ktBase, ktType: ktBase, defaultVal: "emptyMap()" };
  }
  return { ktBase, ktType: ktBase };
}

function renderEnumFromSchema(name: string, schema: JsonSchemaObject): string {
  const values = schema.enum ?? [];
  const entries = values.map(
    (v) => `    @SerialName(${JSON.stringify(v)})\n    ${screamingSnakeCase(v)}(${JSON.stringify(v)}),`,
  );
  return `@Serializable\nenum class ${name}(val wireName: String) {\n${entries.join("\n")}\n}`;
}

function renderDataClassFromSchema(
  name: string,
  schema: JsonSchemaObject,
  allSchemas: Record<string, JsonSchemaObject>,
): string {
  const props = schema.properties ?? {};
  const requiredSet = new Set(schema.required ?? []);
  const entries = Object.entries(props);
  if (entries.length === 0) {
    return `@Serializable\ndata class ${name}Dto(val raw: JsonObject = JsonObject(emptyMap()))`;
  }

  const lines = entries.map(([propName, propSchema]) => {
    const isReq = requiredSet.has(propName);
    const { ktType, defaultVal } = mapJsonTypeToKotlin(propSchema, isReq, allSchemas);
    const fieldName = camelCase(propName);
    const serialAnnotation =
      fieldName !== propName ? `@SerialName("${propName}") ` : "";
    const def = defaultVal !== undefined ? ` = ${defaultVal}` : "";
    return `    ${serialAnnotation}val ${fieldName}: ${ktType}${def},`;
  });

  return `@Serializable\ndata class ${name}Dto(\n${lines.join("\n")}\n)`;
}

function renderSealedUnionFromSchema(
  name: string,
  schema: JsonSchemaObject,
  allSchemas: Record<string, JsonSchemaObject>,
): string {
  const disc = schema.discriminator?.propertyName || "type";
  const variants = schema.oneOf ?? [];

  const firstProps = variants[0]?.properties ?? {};
  const firstReq = new Set(variants[0]?.required ?? []);
  const sharedFields: Array<{ propName: string; fieldName: string; ktType: string }> =
    [];
  for (const [propName, propSchema] of Object.entries(firstProps)) {
    if (propName === disc || !firstReq.has(propName)) continue;
    const baseMapped = mapJsonTypeToKotlin(propSchema, true, allSchemas).ktType;
    const inAll = variants.every((v) => {
      const req = new Set(v.required ?? []);
      const s = v.properties?.[propName];
      return (
        Boolean(s) &&
        req.has(propName) &&
        mapJsonTypeToKotlin(s!, true, allSchemas).ktType === baseMapped
      );
    });
    if (inAll) {
      sharedFields.push({
        propName,
        fieldName: camelCase(propName),
        ktType: baseMapped,
      });
    }
  }
  const sharedNames = new Set(sharedFields.map((f) => f.propName));

  const abstractLines = sharedFields.map(
    (f) => `    abstract val ${f.fieldName}: ${f.ktType}`,
  );
  const variantBlocks = variants.map((variant) => {
    const tag = variant.properties?.[disc]?.enum?.[0] ?? "unknown";
    const className = pascalCase(tag);
    const reqSet = new Set(variant.required ?? []);
    const propEntries = Object.entries(variant.properties ?? {}).filter(
      ([k]) => k !== disc,
    );

    if (propEntries.length === 0) {
      return `    @Serializable\n    @SerialName("${tag}")\n    data object ${className} : ${name}()`;
    }

    const lines = propEntries.map(([propName, propSchema]) => {
      const isReq = reqSet.has(propName);
      const { ktType, defaultVal } = mapJsonTypeToKotlin(
        propSchema,
        isReq,
        allSchemas,
      );
      const fieldName = camelCase(propName);
      const serialAnnotation =
        fieldName !== propName ? `@SerialName("${propName}") ` : "";
      const mod = sharedNames.has(propName) ? "override val" : "val";
      const def =
        !sharedNames.has(propName) && defaultVal !== undefined
          ? ` = ${defaultVal}`
          : "";
      return `        ${serialAnnotation}${mod} ${fieldName}: ${ktType}${def},`;
    });

    return `    @Serializable\n    @SerialName("${tag}")\n    data class ${className}(\n${lines.join("\n")}\n    ) : ${name}()`;
  });

  const body = [...abstractLines, ...variantBlocks].join("\n\n");
  return `@Serializable\n@JsonClassDiscriminator("${disc}")\nsealed class ${name} {\n${body}\n}`;
}

function renderKotlinStringSet(name: string, values: readonly string[]): string {
  const items = values.map((v) => JSON.stringify(v)).join(", ");
  return `    val ${name}: Set<String> = setOf(${items})`;
}

export function generateKotlinProtocol(): string {
  const doc = buildOpenApiDocument() as unknown as OpenApiDocument;
  const schemas = doc.components?.schemas ?? {};

  const enumBlocks: string[] = [];
  const unionBlocks: string[] = [];
  const dtoBlocks: string[] = [];

  for (const [name, schema] of Object.entries(schemas)) {
    if (isPrimitiveEnum(schema)) {
      enumBlocks.push(renderEnumFromSchema(name, schema));
    } else if (isDiscriminatedUnionSchema(schema)) {
      unionBlocks.push(renderSealedUnionFromSchema(name, schema, schemas));
    } else {
      dtoBlocks.push(renderDataClassFromSchema(name, schema, schemas));
    }
  }

  const modelConstants = MODEL_CATALOG.map(
    (m) =>
      `    const val ${m.id.replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase()} = "${m.id}"`,
  ).join("\n");

  return `// AUTO-GENERATED by @orch/protocol codegen from OpenAPI schema. DO NOT EDIT BY HAND.
@file:OptIn(ExperimentalSerializationApi::class)

package com.orch.app.protocol

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

object OrchConstants {
    const val DEFAULT_CLOUD_API_URL = "${DEFAULT_CLOUD_API_URL}"
    const val DEFAULT_WEB_APP_URL = "${DEFAULT_WEB_APP_URL}"
    const val CLOUD_SCRATCH_WORKSPACE = "${CLOUD_SCRATCH_WORKSPACE}"
    const val LOCAL_SCRATCH_WORKSPACE = "${LOCAL_SCRATCH_WORKSPACE}"
    const val MAX_ATTACHMENT_SOURCE_BYTES = ${MAX_ATTACHMENT_SOURCE_BYTES}L
    const val MAX_TEXT_FILE_BYTES = ${MAX_TEXT_FILE_BYTES}L
    const val MAX_ATTACHMENT_TOTAL_BYTES = ${MAX_ATTACHMENT_TOTAL_BYTES}L
    const val AUTO_COMPACT_RATIO = ${AUTO_COMPACT_RATIO}
    const val DEFAULT_MODEL_ID = "${MODEL_CATALOG[0]!.id}"
    val DEFAULT_THINKING_LEVEL: ThinkingLevel = ThinkingLevel.${screamingSnakeCase(DEFAULT_THINKING_LEVEL)}
${modelConstants}
${renderKotlinStringSet("RASTER_EXTENSIONS", RASTER_EXTENSIONS)}
${renderKotlinStringSet("IMAGE_VIEWER_EXTENSIONS", IMAGE_VIEWER_EXTENSIONS)}
${renderKotlinStringSet("VIDEO_EXTENSIONS", VIDEO_EXTENSIONS)}
${renderKotlinStringSet("AUDIO_EXTENSIONS", AUDIO_EXTENSIONS)}
${renderKotlinStringSet("MARKDOWN_EXTENSIONS", MARKDOWN_EXTENSIONS)}
${renderKotlinStringSet("PDF_EXTENSIONS", PDF_EXTENSIONS)}
${renderKotlinStringSet("BINARY_EXTENSIONS", BINARY_EXTENSIONS)}
}

val OrchJson = Json {
    ignoreUnknownKeys = false
    encodeDefaults = true
    explicitNulls = false
}

// =============================================================================
// Generated Enums (from OpenAPI)
// =============================================================================

${enumBlocks.join("\n\n")}

// =============================================================================
// Generated Discriminated Event & View Unions (from OpenAPI)
// =============================================================================

${unionBlocks.join("\n\n")}

// =============================================================================
// Generated REST DTOs (from OpenAPI)
// =============================================================================

${dtoBlocks.join("\n\n")}
`;
}

function resolveJsonTypeFromSchema(
  schema: JsonSchemaObject,
  schemas: Record<string, JsonSchemaObject>,
): { ktType: string; serializerExpr: string } {
  if (schema.$ref) {
    const target = refName(schema.$ref);
    const targetSchema = schemas[target];
    const ktType =
      isPrimitiveEnum(targetSchema) || isDiscriminatedUnionSchema(targetSchema)
        ? target
        : `${target}Dto`;
    return { ktType, serializerExpr: `${ktType}.serializer()` };
  }
  if (schema.type === "array" && schema.items?.$ref) {
    const item = refName(schema.items.$ref);
    const itemSchema = schemas[item];
    const itemType =
      isPrimitiveEnum(itemSchema) || isDiscriminatedUnionSchema(itemSchema)
        ? item
        : `${item}Dto`;
    return {
      ktType: `List<${itemType}>`,
      serializerExpr: `ListSerializer(${itemType}.serializer())`,
    };
  }
  return { ktType: "JsonElement", serializerExpr: "JsonElement.serializer()" };
}

function buildKotlinUrlExpr(rawPath: string): string {
  const replaced = rawPath.replace(/\{([^}]+)\}/g, (_m, k) => `$${camelCase(k)}`);
  return `"\${cleanBaseUrl()}${replaced}"`;
}

function emitQueryParamLines(
  queryParams: Array<{ paramName: string; varName: string; ktBase: string; required: boolean }>,
  indent: string,
  extraParams: Array<[string, string]> = [],
): string[] {
  const lines: string[] = [];
  for (const q of queryParams) {
    if (q.required) {
      lines.push(`${indent}parameter("${q.paramName}", ${q.varName})`);
    } else if (q.ktBase === "String") {
      lines.push(
        `${indent}if (!${q.varName}.isNullOrBlank()) parameter("${q.paramName}", ${q.varName})`,
      );
    } else {
      lines.push(
        `${indent}if (${q.varName} != null) parameter("${q.paramName}", ${q.varName})`,
      );
    }
  }
  for (const [k, v] of extraParams) {
    lines.push(`${indent}parameter("${k}", ${JSON.stringify(v)})`);
  }
  return lines;
}

export function generateKotlinClient(): string {
  const doc = buildOpenApiDocument() as unknown as OpenApiDocument;
  const schemas = doc.components?.schemas ?? {};
  const methods: string[] = [];
  const usedVerbs = new Set<string>();

  for (const [rawPath, pathItem] of Object.entries(doc.paths ?? {})) {
    for (const httpMethod of ["get", "post", "put", "patch", "delete"] as const) {
      const op = pathItem[httpMethod];
      if (!op?.operationId || op.operationId === "gatewayChatCompletions") continue;

      const opId = op.operationId;
      const isPublic = Array.isArray(op.security) && op.security.length === 0;
      const params = op.parameters ?? [];
      const pathParams = params
        .filter((p) => p.in === "path")
        .map((p) => ({
          varName: camelCase(p.name),
          ktType: mapJsonTypeToKotlin(p.schema, true, schemas).ktBase,
        }));
      const queryParams = params
        .filter((p) => p.in === "query")
        .map((p) => {
          const req = Boolean(p.required);
          const mapped = mapJsonTypeToKotlin(p.schema, req, schemas, true);
          return {
            paramName: p.name,
            varName: camelCase(p.name),
            ktBase: mapped.ktBase,
            ktType: req ? mapped.ktBase : `${mapped.ktBase}?`,
            required: req,
          };
        });

      const reqJsonSchema = op.requestBody?.content?.["application/json"]?.schema;
      const isBinaryReq = Boolean(op.requestBody?.content?.["application/octet-stream"]);
      const reqDto = reqJsonSchema
        ? resolveJsonTypeFromSchema(reqJsonSchema, schemas).ktType
        : null;

      const res200 = (op.responses?.["200"] ?? op.responses?.["202"])?.content ?? {};
      const sseSchema = res200["text/event-stream"]?.schema;
      const jsonSchema = res200["application/json"]?.schema;
      const hasBinaryRes = Boolean(res200["application/octet-stream"]);
      const urlExpr = buildKotlinUrlExpr(rawPath);

      if (sseSchema) {
        const { ktType, serializerExpr } = resolveJsonTypeFromSchema(sseSchema, schemas);
        const supportsLastEventId = opId === "streamUserEvents";
        const sigArgs: string[] = [
          ...pathParams.map((p) => `${p.varName}: ${p.ktType}`),
          ...(reqDto ? [`req: ${reqDto}`] : []),
          ...queryParams.map((q) =>
            q.required ? `${q.varName}: ${q.ktType}` : `${q.varName}: ${q.ktType} = null`,
          ),
          ...(supportsLastEventId ? [`lastEventId: String? = null`] : []),
        ];
        const reqLines = [
          `            url(${urlExpr})`,
          ...emitQueryParamLines(queryParams, "            "),
          `            method = HttpMethod.${pascalCase(httpMethod)}`,
          ...(supportsLastEventId
            ? [`            if (!lastEventId.isNullOrBlank()) header("Last-Event-ID", lastEventId)`]
            : []),
          ...(reqDto
            ? [
                `            contentType(ContentType.Application.Json)`,
                `            header(HttpHeaders.Accept, "text/event-stream")`,
                `            setBody(req)`,
              ]
            : [`            header(HttpHeaders.Accept, "text/event-stream")`]),
        ];
        methods.push(
          `    fun ${opId}(${sigArgs.join(", ")}): Flow<${ktType}> = streamSse(\n        serializer = ${serializerExpr},\n        requestBuilder = {\n${reqLines.join("\n")}\n        },\n    )`,
        );
        continue;
      }

      if (isBinaryReq && jsonSchema) {
        usedVerbs.add(httpMethod);
        const { ktType } = resolveJsonTypeFromSchema(jsonSchema, schemas);
        const reqQueries = queryParams.filter((q) => q.required);
        const optQueries = queryParams.filter((q) => !q.required);

        const contentArgs = [
          ...pathParams.map((p) => `${p.varName}: ${p.ktType}`),
          ...reqQueries.map((q) => `${q.varName}: ${q.ktType}`),
          `content: OutgoingContent`,
          ...optQueries.map((q) => `${q.varName}: ${q.ktType} = null`),
        ];
        const innerLines = [
          ...emitQueryParamLines(queryParams, "            "),
          `            setBody(content)`,
        ];
        methods.push(
          `    suspend fun ${opId}(\n        ${contentArgs.join(",\n        ")},\n    ): ${ktType} = requestJson {\n        ${httpMethod}(${urlExpr}) {\n${innerLines.join("\n")}\n        }\n    }`,
        );

        const bytesArgs = [
          ...pathParams.map((p) => `${p.varName}: ${p.ktType}`),
          ...reqQueries.map((q) => `${q.varName}: ${q.ktType}`),
          `bytes: ByteArray`,
          `mime: String`,
          ...optQueries.map((q) => `${q.varName}: ${q.ktType} = null`),
        ];
        const passArgs = [
          ...pathParams.map((p) => `${p.varName} = ${p.varName}`),
          ...reqQueries.map((q) => `${q.varName} = ${q.varName}`),
          `content = ByteArrayContent(bytes, ContentType.parse(mime))`,
          ...optQueries.map((q) => `${q.varName} = ${q.varName}`),
        ];
        methods.push(
          `    suspend fun ${opId}(\n        ${bytesArgs.join(",\n        ")},\n    ): ${ktType} = ${opId}(\n        ${passArgs.join(",\n        ")},\n    )`,
        );
        continue;
      }

      if (jsonSchema) {
        usedVerbs.add(httpMethod);
        const visibleQueries = hasBinaryRes
          ? queryParams.filter((q) => q.paramName !== "raw")
          : queryParams;
        const reqQueries = visibleQueries.filter((q) => q.required);
        const optQueries = visibleQueries.filter((q) => !q.required);
        const { ktType } = resolveJsonTypeFromSchema(jsonSchema, schemas);
        const sigArgs = [
          ...pathParams.map((p) => `${p.varName}: ${p.ktType}`),
          ...reqQueries.map((q) => `${q.varName}: ${q.ktType}`),
          ...(reqDto ? [`req: ${reqDto}`] : []),
          ...optQueries.map((q) => `${q.varName}: ${q.ktType} = null`),
        ];
        const paramLines = emitQueryParamLines(visibleQueries, "            ");
        const bodyLines = reqDto
          ? [
              `            contentType(ContentType.Application.Json)`,
              `            setBody(req)`,
            ]
          : [];
        const clientArg = isPublic ? "client = publicHttp" : "";
        const innerLines = [...paramLines, ...bodyLines];
        const callBlock =
          innerLines.length === 0
            ? `${httpMethod}(${urlExpr})`
            : `${httpMethod}(${urlExpr}) {\n${innerLines.join("\n")}\n        }`;
        methods.push(
          `    suspend fun ${opId}(${sigArgs.join(", ")}): ${ktType} =\n        requestJson(${clientArg}) {\n            ${callBlock}\n        }`,
        );

        if (hasBinaryRes) {
          const streamOpId = opId.replace(/Content$/, "ToChannel");
          const streamArgs = [
            ...pathParams.map((p) => `${p.varName}: ${p.ktType}`),
            ...reqQueries.map((q) => `${q.varName}: ${q.ktType}`),
            ...optQueries.map((q) => `${q.varName}: ${q.ktType} = null`),
            `block: suspend (ByteReadChannel) -> Unit`,
          ];
          const bytesParamLines = emitQueryParamLines(visibleQueries, "            ", [
            ["raw", "true"],
          ]);
          methods.push(
            `    suspend fun ${streamOpId}(\n        ${streamArgs.join(",\n        ")},\n    ) = streamBytesToChannel(\n        requestBuilder = {\n            url(${urlExpr})\n${bytesParamLines.join("\n")}\n        },\n        block = block,\n    )`,
          );
        }
        continue;
      }

      if (hasBinaryRes) {
        usedVerbs.add(httpMethod);
        const reqQueries = queryParams.filter((q) => q.required);
        const optQueries = queryParams.filter((q) => !q.required);
        const streamArgs = [
          ...pathParams.map((p) => `${p.varName}: ${p.ktType}`),
          ...reqQueries.map((q) => `${q.varName}: ${q.ktType}`),
          ...optQueries.map((q) => `${q.varName}: ${q.ktType} = null`),
          `block: suspend (ByteReadChannel) -> Unit`,
        ];
        const paramLines = emitQueryParamLines(queryParams, "            ");
        methods.push(
          `    suspend fun ${opId}ToChannel(\n        ${streamArgs.join(",\n        ")},\n    ) = streamBytesToChannel(\n        requestBuilder = {\n            url(${urlExpr})\n${paramLines.join("\n")}\n        },\n        block = block,\n    )`,
        );
      }
    }
  }

  const verbImports = Array.from(usedVerbs)
    .sort()
    .map((v) => `import io.ktor.client.request.${v}`);

  return `// AUTO-GENERATED by @orch/protocol codegen from OpenAPI routes. DO NOT EDIT BY HAND.
package com.orch.app.protocol

import com.orch.app.BuildConfig
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.plugins.ResponseException
import io.ktor.client.plugins.auth.clearAuthTokens
import io.ktor.client.plugins.sse.SSEClientException
import io.ktor.client.plugins.sse.sse
import io.ktor.client.plugins.websocket.ClientWebSocketSession
import io.ktor.client.plugins.websocket.webSocketSession
import io.ktor.client.request.HttpRequestBuilder
${verbImports.join("\n")}
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.prepareGet
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import io.ktor.http.content.OutgoingContent
import io.ktor.http.contentType
import io.ktor.utils.io.ByteReadChannel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException

class OrchClient(
    private val http: HttpClient,
    private val publicHttp: HttpClient = OrchNetwork.publicKtor,
    private val baseUrlProvider: () -> String = { BuildConfig.CLOUD_API_URL },
) {
    private fun cleanBaseUrl(): String = baseUrlProvider().trimEnd('/')

    fun clearAuthCache() {
        http.clearAuthTokens()
    }

    private suspend fun toApiErrorResponse(resp: HttpResponse): OrchApiException {
        val raw = runCatching { resp.bodyAsText() }.getOrDefault("")
        val parsed = runCatching { OrchJson.decodeFromString(ApiErrorDto.serializer(), raw) }.getOrNull()
        return OrchApiException(
            statusCode = resp.status.value,
            code = parsed?.code ?: "HTTP_\${resp.status.value}",
            message = parsed?.error ?: raw.ifBlank { "HTTP \${resp.status.value}" },
        )
    }

    private suspend inline fun <reified T> requestJson(
        client: HttpClient = http,
        crossinline block: suspend HttpClient.() -> HttpResponse,
    ): T {
        val resp = try {
            client.block()
        } catch (e: ResponseException) {
            throw toApiErrorResponse(e.response)
        }
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
        return resp.body()
    }

    private suspend fun streamBytesToChannel(
        requestBuilder: HttpRequestBuilder.() -> Unit,
        block: suspend (ByteReadChannel) -> Unit,
    ) {
        try {
            http.prepareGet(requestBuilder).execute { resp ->
                if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
                block(resp.bodyAsChannel())
            }
        } catch (e: ResponseException) {
            throw toApiErrorResponse(e.response)
        }
    }

    private fun <T> streamSse(
        serializer: KSerializer<T>,
        requestBuilder: HttpRequestBuilder.() -> Unit,
    ): Flow<T> = flow {
        try {
            http.sse(request = requestBuilder) {
                incoming.collect { event ->
                    val data = event.data
                    if (data.isNullOrBlank() || data == "heartbeat" || event.event == "heartbeat") {
                        return@collect
                    }
                    try {
                        emit(OrchJson.decodeFromString(serializer, data))
                    } catch (e: SerializationException) {
                        throw OrchApiException(0, "PROTOCOL_ERROR", "Malformed SSE frame: \${e.message}")
                    }
                }
            }
        } catch (e: SSEClientException) {
            val resp = e.response
            if (resp != null) throw toApiErrorResponse(resp)
            throw OrchApiException(0, "SSE_ERROR", e.message ?: "SSE failure")
        }
    }

${methods.join("\n\n")}

    suspend fun openTerminalSession(
        workspaceUri: String,
        cols: Int,
        rows: Int,
    ): ClientWebSocketSession {
        val ticket = createWsTicket(
            WsTicketRequestDto(
                purpose = WsTicketPurpose.TERMINAL,
                workspaceUri = workspaceUri,
            ),
        )
        val wsBase = cleanBaseUrl()
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        return publicHttp.webSocketSession(urlString = "$wsBase\${ticket.wsPath}") {
            url {
                parameters.append("cols", cols.toString())
                parameters.append("rows", rows.toString())
            }
        }
    }

    suspend fun openDictationSession(wsPath: String): ClientWebSocketSession {
        val wsBase = cleanBaseUrl()
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        return publicHttp.webSocketSession(urlString = "$wsBase$wsPath")
    }
}
`;
}
