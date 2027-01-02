use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

use serde_json::Value;

const MOBILE_PATHS: &[&str] = &[
    "/v1/auth/exchange",
    "/v1/auth/me",
    "/v1/bootstrap",
    "/v1/budget",
    "/v1/workspaces",
    "/v1/workspaces/warm",
    "/v1/threads",
    "/v1/threads/{id}",
    "/v1/threads/{id}/diff",
    "/v1/threads/{id}/runs",
    "/v1/threads/{id}/steer",
    "/v1/runs/{id}/cancel",
    "/v1/interactions/{id}/respond",
    "/v1/policies",
    "/v1/policies/{id}",
    "/v1/files",
    "/v1/files/content",
    "/v1/files/search",
    "/v1/events",
    "/v1/push/register",
    "/v1/gateway/transcribe/token",
    "/v1/gateway/composio/toolkits",
    "/v1/gateway/composio/connect",
    "/v1/gateway/composio/connections/{id}",
    "/v1/terminal/ws",
];

const EXTRA_ROOT_SCHEMAS: &[&str] = &[
    "OkResponse",
    "TerminalClientFrame",
    "TerminalServerFrame",
];

fn snake_to_pascal(s: &str) -> String {
    s.split('_')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => {
                    let mut out = String::new();
                    out.extend(first.to_uppercase());
                    out.push_str(chars.as_str());
                    out
                }
            }
        })
        .collect()
}

fn snake_to_screaming(s: &str) -> String {
    s.to_ascii_uppercase()
}

fn collect_refs(value: &Value, refs: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            if let Some(Value::String(r)) = map.get("$ref")
                && let Some(name) = r.strip_prefix("#/components/schemas/")
            {
                refs.insert(name.to_string());
            }
            for v in map.values() {
                collect_refs(v, refs);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_refs(item, refs);
            }
        }
        _ => {}
    }
}

fn collect_mobile_schemas(doc: &Value) -> BTreeSet<String> {
    let mut queue = BTreeSet::new();
    for root in EXTRA_ROOT_SCHEMAS {
        queue.insert((*root).to_string());
    }

    if let Some(paths) = doc.get("paths").and_then(Value::as_object) {
        for path in MOBILE_PATHS {
            let Some(path_item) = paths.get(*path).and_then(Value::as_object) else {
                continue;
            };
            for op in path_item.values() {
                if let Some(req_body) = op.get("requestBody") {
                    collect_refs(req_body, &mut queue);
                }
                if let Some(responses) = op.get("responses").and_then(Value::as_object) {
                    for status in ["200", "202"] {
                        if let Some(resp) = responses.get(status) {
                            collect_refs(resp, &mut queue);
                        }
                    }
                }
            }
        }
    }

    let schemas = doc
        .get("components")
        .and_then(|c| c.get("schemas"))
        .and_then(Value::as_object);

    let mut visited = BTreeSet::new();
    while let Some(name) = queue.pop_first() {
        if !visited.insert(name.clone()) {
            continue;
        }
        if let Some(schema) = schemas.and_then(|s| s.get(&name)) {
            let mut nested = BTreeSet::new();
            collect_refs(schema, &mut nested);
            for dep in nested {
                if !visited.contains(&dep) {
                    queue.insert(dep);
                }
            }
        }
    }
    visited
}

fn is_enum_schema(schema: &Value) -> bool {
    schema.get("type").and_then(Value::as_str) == Some("string")
        && schema.get("enum").and_then(Value::as_array).is_some()
}

fn is_one_of_schema(schema: &Value) -> bool {
    schema.get("oneOf").and_then(Value::as_array).is_some()
}

fn kt_schema_name(schema_name: &str, schema: &Value) -> String {
    if is_enum_schema(schema) {
        return schema_name.to_string();
    }
    if matches!(
        schema_name,
        "AuthExchangeRequest"
            | "WarmWorkspaceRequest"
            | "TimelineBlockBody"
            | "InteractionKind"
            | "UserEventPayload"
            | "PushSubscriptionKeys"
            | "WebPushSubscription"
    ) {
        return schema_name.to_string();
    }
    if is_one_of_schema(schema)
        && !matches!(
            schema_name,
            "WorkedItem" | "TerminalClientFrame" | "TerminalServerFrame"
        )
    {
        return schema_name.to_string();
    }
    format!("{schema_name}Dto")
}

#[derive(Clone, Debug)]
enum KtType {
    String,
    Boolean,
    Int,
    Long,
    Double,
    List(Box<KtType>),
    Ref {
        kt_name: String,
    },
}

impl KtType {
    fn render(&self, nullable: bool) -> String {
        let base = match self {
            Self::String => "String".to_string(),
            Self::Boolean => "Boolean".to_string(),
            Self::Int => "Int".to_string(),
            Self::Long => "Long".to_string(),
            Self::Double => "Double".to_string(),
            Self::List(inner) => format!("List<{}>", inner.render(false)),
            Self::Ref { kt_name } => kt_name.clone(),
        };
        if nullable {
            format!("{base}?")
        } else {
            base
        }
    }
}

fn resolve_type(
    prop: &Value,
    schemas: &serde_json::Map<String, Value>,
) -> Result<(KtType, bool), String> {
    if let Some(r) = prop.get("$ref").and_then(Value::as_str) {
        let schema_name = r
            .strip_prefix("#/components/schemas/")
            .ok_or_else(|| format!("Unsupported $ref: {r}"))?;
        let target = schemas
            .get(schema_name)
            .ok_or_else(|| format!("Missing referenced schema: {schema_name}"))?;
        return Ok((
            KtType::Ref {
                kt_name: kt_schema_name(schema_name, target),
            },
            false,
        ));
    }

    if let Some(one_of) = prop
        .get("oneOf")
        .or_else(|| prop.get("anyOf"))
        .and_then(Value::as_array)
    {
        let non_null: Vec<&Value> = one_of
            .iter()
            .filter(|v| v.get("type").and_then(Value::as_str) != Some("null"))
            .collect();
        let has_null = non_null.len() < one_of.len();
        if non_null.len() == 1 {
            let (ty, inner_null) = resolve_type(non_null[0], schemas)?;
            return Ok((ty, has_null || inner_null));
        }
    }

    let (type_str, nullable) = match prop.get("type") {
        Some(Value::String(s)) => (s.as_str(), false),
        Some(Value::Array(arr)) => {
            let non_null: Vec<&str> = arr
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| *s != "null")
                .collect();
            let has_null = non_null.len() < arr.len();
            if non_null.len() == 1 {
                (non_null[0], has_null)
            } else {
                return Err(format!("Unsupported type array in OpenAPI schema: {prop}"));
            }
        }
        _ => return Err(format!("Unsupported OpenAPI property schema: {prop}")),
    };

    let kt_type = match type_str {
        "string" => KtType::String,
        "boolean" => KtType::Boolean,
        "integer" => match prop.get("format").and_then(Value::as_str) {
            Some("int32") => KtType::Int,
            _ => KtType::Long,
        },
        "number" => KtType::Double,
        "array" => {
            let items = prop
                .get("items")
                .ok_or_else(|| format!("Array property missing items: {prop}"))?;
            let (elem, _) = resolve_type(items, schemas)?;
            KtType::List(Box::new(elem))
        }
        other => return Err(format!("Unsupported OpenAPI type '{other}' in {prop}")),
    };
    Ok((kt_type, nullable))
}

struct FieldSpec {
    name: String,
    ty: KtType,
    nullable: bool,
    required: bool,
    default_expr: Option<String>,
}

fn build_fields(
    schema_name: &str,
    obj: &Value,
    schemas: &serde_json::Map<String, Value>,
    skip_fields: &[&str],
) -> Result<Vec<FieldSpec>, String> {
    let required: BTreeSet<String> = obj
        .get("required")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let props = obj
        .get("properties")
        .and_then(Value::as_object)
        .ok_or_else(|| format!("Object schema {schema_name} missing properties"))?;

    let mut fields = Vec::new();
    for (name, prop) in props {
        if skip_fields.contains(&name.as_str()) {
            continue;
        }
        let (ty, nullable) = resolve_type(prop, schemas)?;
        let is_req = required.contains(name);
        let default_expr = if nullable {
            Some("null".to_string())
        } else if schema_name == "OkResponse" && name == "ok" {
            Some("true".to_string())
        } else if matches!(ty, KtType::List(_)) {
            Some("emptyList()".to_string())
        } else if !is_req {
            match &ty {
                KtType::Boolean => Some("false".to_string()),
                KtType::Long => Some("0L".to_string()),
                KtType::Int => Some("0".to_string()),
                KtType::Double => Some("0.0".to_string()),
                KtType::String => Some("\"\"".to_string()),
                KtType::List(_) | KtType::Ref { .. } => None,
            }
        } else {
            None
        };

        fields.push(FieldSpec {
            name: name.clone(),
            ty,
            nullable,
            required: is_req,
            default_expr,
        });
    }
    Ok(fields)
}

fn render_fields(out: &mut String, fields: &[FieldSpec], indent: &str) {
    for f in fields {
        let type_str = f.ty.render(f.nullable);
        if let Some(def) = &f.default_expr {
            let _ = writeln!(out, "{indent}val {}: {type_str} = {def},", f.name);
        } else {
            let _ = writeln!(out, "{indent}val {}: {type_str},", f.name);
        }
    }
}

fn render_enum(out: &mut String, kt_name: &str, schema: &Value) -> Result<(), String> {
    let values = schema
        .get("enum")
        .and_then(Value::as_array)
        .ok_or_else(|| format!("Enum {kt_name} missing values"))?;
    let _ = writeln!(out, "@Serializable");
    let _ = writeln!(out, "enum class {kt_name} {{");
    for v in values {
        let wire = v
            .as_str()
            .ok_or_else(|| format!("Non-string enum value in {kt_name}"))?;
        let ident = snake_to_screaming(wire);
        let _ = writeln!(out, "    @SerialName(\"{wire}\") {ident},");
    }
    let _ = writeln!(out, "}}");
    let _ = writeln!(out);
    Ok(())
}

fn render_data_class(
    out: &mut String,
    schema_name: &str,
    kt_name: &str,
    obj: &Value,
    schemas: &serde_json::Map<String, Value>,
) -> Result<(), String> {
    let fields = build_fields(schema_name, obj, schemas, &[])?;
    let _ = writeln!(out, "@Serializable");
    let _ = writeln!(out, "data class {kt_name}(");
    render_fields(out, &fields, "    ");
    let _ = writeln!(out, ")");
    let _ = writeln!(out);
    Ok(())
}

fn find_discriminator_and_tag(variant: &Value) -> Option<(String, String)> {
    let props = variant.get("properties")?.as_object()?;
    for (k, v) in props {
        if let Some(arr) = v.get("enum").and_then(Value::as_array)
            && arr.len() == 1
            && let Some(tag) = arr[0].as_str()
        {
            return Some((k.clone(), tag.to_string()));
        }
    }
    None
}

fn render_worked_item_union(
    out: &mut String,
    kt_name: &str,
    variants: &[Value],
    schemas: &serde_json::Map<String, Value>,
) -> Result<(), String> {
    let mut parsed_variants = Vec::new();
    for v in variants {
        let all_of = v
            .get("allOf")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("Expected allOf in {kt_name} variant"))?;
        let mut target_schema_name = None;
        let mut tag_info = None;
        for part in all_of {
            if let Some(r) = part.get("$ref").and_then(Value::as_str) {
                target_schema_name = r.strip_prefix("#/components/schemas/").map(str::to_string);
            } else if let Some((disc, tag)) = find_discriminator_and_tag(part) {
                tag_info = Some((disc, tag));
            }
        }
        let target_name = target_schema_name
            .ok_or_else(|| format!("Missing $ref in {kt_name} variant"))?;
        let target_schema = schemas
            .get(&target_name)
            .ok_or_else(|| format!("Missing schema {target_name}"))?;
        let target_kt = kt_schema_name(&target_name, target_schema);
        let (disc, tag) = tag_info.ok_or_else(|| format!("Missing tag in {kt_name} variant"))?;
        let variant_kt = snake_to_pascal(&tag);
        parsed_variants.push((disc, tag, variant_kt, target_kt));
    }

    let disc = &parsed_variants[0].0;
    let serializer_name = format!("{kt_name}Serializer");

    let _ = writeln!(out, "@Serializable(with = {serializer_name}::class)");
    let _ = writeln!(out, "sealed interface {kt_name} {{");
    for (_, _, variant_kt, target_kt) in &parsed_variants {
        let _ = writeln!(out, "    data class {variant_kt}(val v1: {target_kt}) : {kt_name}");
    }
    let _ = writeln!(out, "}}");
    let _ = writeln!(out);

    let _ = writeln!(out, "object {serializer_name} : KSerializer<{kt_name}> {{");
    let _ = writeln!(
        out,
        "    override val descriptor: SerialDescriptor = buildClassSerialDescriptor(\"{kt_name}\")"
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "    override fun deserialize(decoder: Decoder): {kt_name} {{");
    let _ = writeln!(out, "        val jsonDecoder = decoder as? JsonDecoder");
    let _ = writeln!(
        out,
        "            ?: throw SerializationException(\"{kt_name} requires JSON\")"
    );
    let _ = writeln!(out, "        val obj = jsonDecoder.decodeJsonElement().jsonObject");
    let _ = writeln!(
        out,
        "        return when (val tag = obj[\"{disc}\"]?.jsonPrimitive?.content) {{"
    );
    for (_, tag, variant_kt, target_kt) in &parsed_variants {
        let _ = writeln!(out, "            \"{tag}\" -> {kt_name}.{variant_kt}(");
        let _ = writeln!(
            out,
            "                jsonDecoder.json.decodeFromJsonElement({target_kt}.serializer(), obj)"
        );
        let _ = writeln!(out, "            )");
    }
    let _ = writeln!(
        out,
        "            else -> throw SerializationException(\"Unknown {kt_name} {disc}: $tag\")"
    );
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "    override fun serialize(encoder: Encoder, value: {kt_name}) {{"
    );
    let _ = writeln!(out, "        val jsonEncoder = encoder as? JsonEncoder");
    let _ = writeln!(
        out,
        "            ?: throw SerializationException(\"{kt_name} requires JSON\")"
    );
    let _ = writeln!(out, "        val (tag, body) = when (value) {{");
    for (_, tag, variant_kt, target_kt) in &parsed_variants {
        let _ = writeln!(
            out,
            "            is {kt_name}.{variant_kt} -> \"{tag}\" to jsonEncoder.json.encodeToJsonElement("
        );
        let _ = writeln!(out, "                {target_kt}.serializer(),");
        let _ = writeln!(out, "                value.v1,");
        let _ = writeln!(out, "            ).jsonObject");
    }
    let _ = writeln!(out, "        }}");
    let _ = writeln!(
        out,
        "        val merged = LinkedHashMap<String, JsonElement>(body.size + 1)"
    );
    let _ = writeln!(out, "        merged[\"{disc}\"] = JsonPrimitive(tag)");
    let _ = writeln!(out, "        merged.putAll(body)");
    let _ = writeln!(out, "        jsonEncoder.encodeJsonElement(JsonObject(merged))");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out);
    Ok(())
}

fn render_one_of_union(
    out: &mut String,
    schema_name: &str,
    kt_name: &str,
    schema: &Value,
    schemas: &serde_json::Map<String, Value>,
) -> Result<(), String> {
    let variants = schema
        .get("oneOf")
        .and_then(Value::as_array)
        .ok_or_else(|| format!("Union {schema_name} missing oneOf"))?;

    if variants.first().and_then(|v| v.get("allOf")).is_some() {
        return render_worked_item_union(out, kt_name, variants, schemas);
    }

    let mut disc_key: Option<String> = None;
    let mut rendered_variants = Vec::new();
    for v in variants {
        let (disc, tag) = find_discriminator_and_tag(v)
            .ok_or_else(|| format!("Union {schema_name} variant missing discriminator"))?;
        if let Some(existing) = &disc_key {
            if existing != &disc {
                return Err(format!("Mixed discriminators in {schema_name}"));
            }
        } else {
            disc_key = Some(disc.clone());
        }
        let variant_name = snake_to_pascal(&tag);
        let fields = build_fields(schema_name, v, schemas, &[disc.as_str()])?;
        rendered_variants.push((tag, variant_name, fields));
    }

    let disc = disc_key.ok_or_else(|| format!("Empty union {schema_name}"))?;
    let _ = writeln!(out, "@Serializable");
    let _ = writeln!(out, "@JsonClassDiscriminator(\"{disc}\")");
    let _ = writeln!(out, "sealed interface {kt_name} {{");
    for (tag, variant_name, fields) in rendered_variants {
        let _ = writeln!(out, "    @Serializable");
        let _ = writeln!(out, "    @SerialName(\"{tag}\")");
        if fields.is_empty() {
            let _ = writeln!(out, "    data object {variant_name} : {kt_name}");
        } else {
            let _ = writeln!(out, "    data class {variant_name}(");
            render_fields(out, &fields, "        ");
            let _ = writeln!(out, "    ) : {kt_name}");
        }
        let _ = writeln!(out);
    }
    let _ = writeln!(out, "}}");
    let _ = writeln!(out);
    Ok(())
}

fn flattened_union_field_name(schema_name: &str) -> &'static str {
    match schema_name {
        "TimelineBlock" => "body",
        "Interaction" => "kind",
        "UserEvent" => "payload",
        _ => "payload",
    }
}

fn render_all_of_flattened(
    out: &mut String,
    schema_name: &str,
    kt_name: &str,
    schema: &Value,
    schemas: &serde_json::Map<String, Value>,
) -> Result<(), String> {
    let parts = schema
        .get("allOf")
        .and_then(Value::as_array)
        .ok_or_else(|| format!("Expected allOf in {schema_name}"))?;
    let mut union_schema_name = None;
    let mut own_obj = None;
    for part in parts {
        if let Some(r) = part.get("$ref").and_then(Value::as_str) {
            union_schema_name = r.strip_prefix("#/components/schemas/").map(str::to_string);
        } else if part.get("properties").is_some() {
            own_obj = Some(part);
        }
    }
    let union_schema_name =
        union_schema_name.ok_or_else(|| format!("allOf {schema_name} missing union $ref"))?;
    let union_schema = schemas
        .get(&union_schema_name)
        .ok_or_else(|| format!("Missing union schema {union_schema_name}"))?;
    let union_kt = kt_schema_name(&union_schema_name, union_schema);
    let obj = own_obj.ok_or_else(|| format!("allOf {schema_name} missing object part"))?;
    let fields = build_fields(schema_name, obj, schemas, &[])?;
    let union_field = flattened_union_field_name(schema_name);
    let serializer_name = format!("{kt_name}Serializer");

    let _ = writeln!(out, "@Serializable(with = {serializer_name}::class)");
    let _ = writeln!(out, "data class {kt_name}(");
    render_fields(out, &fields, "    ");
    let _ = writeln!(out, "    val {union_field}: {union_kt},");
    let _ = writeln!(out, ")");
    let _ = writeln!(out);

    let _ = writeln!(out, "object {serializer_name} : KSerializer<{kt_name}> {{");
    let _ = writeln!(
        out,
        "    override val descriptor: SerialDescriptor = buildClassSerialDescriptor(\"{kt_name}\")"
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "    override fun deserialize(decoder: Decoder): {kt_name} {{");
    let _ = writeln!(out, "        val jsonDecoder = decoder as? JsonDecoder");
    let _ = writeln!(
        out,
        "            ?: throw SerializationException(\"{kt_name} requires JSON\")"
    );
    let _ = writeln!(out, "        val obj = jsonDecoder.decodeJsonElement().jsonObject");
    let _ = writeln!(
        out,
        "        val {union_field} = jsonDecoder.json.decodeFromJsonElement({union_kt}.serializer(), obj)"
    );
    let _ = writeln!(out, "        return {kt_name}(");
    for f in &fields {
        let decode_expr = match (&f.ty, f.nullable, f.required) {
            (KtType::String, false, _) => format!("obj.requireString(\"{}\")", f.name),
            (KtType::String, true, _) => format!("obj.optionalString(\"{}\")", f.name),
            (KtType::Long, false, _) => format!("obj[\"{}\"]?.jsonPrimitive?.long ?: 0L", f.name),
            (KtType::Long, true, _) => format!("obj[\"{}\"]?.jsonPrimitive?.longOrNull", f.name),
            (KtType::Int, false, _) => format!("obj[\"{}\"]?.jsonPrimitive?.int ?: 0", f.name),
            (KtType::Int, true, _) => format!("obj[\"{}\"]?.jsonPrimitive?.intOrNull", f.name),
            (KtType::Boolean, false, _) => {
                format!("obj[\"{}\"]?.jsonPrimitive?.boolean ?: false", f.name)
            }
            (KtType::Boolean, true, _) => {
                format!("obj[\"{}\"]?.jsonPrimitive?.booleanOrNull", f.name)
            }
            (KtType::Ref { kt_name: ref_kt, .. }, false, _) => format!(
                "jsonDecoder.json.decodeFromJsonElement({ref_kt}.serializer(), obj[\"{}\"] ?: throw SerializationException(\"Missing {}\"))",
                f.name, f.name
            ),
            (KtType::Ref { kt_name: ref_kt, .. }, true, _) => format!(
                "obj[\"{}\"]?.takeUnless {{ it is JsonNull }}?.let {{ jsonDecoder.json.decodeFromJsonElement({ref_kt}.serializer(), it) }}",
                f.name
            ),
            _ => return Err(format!("Unsupported flattened field {} in {schema_name}", f.name)),
        };
        let _ = writeln!(out, "            {} = {decode_expr},", f.name);
    }
    let _ = writeln!(out, "            {union_field} = {union_field},");
    let _ = writeln!(out, "        )");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "    override fun serialize(encoder: Encoder, value: {kt_name}) {{"
    );
    let _ = writeln!(out, "        val jsonEncoder = encoder as? JsonEncoder");
    let _ = writeln!(
        out,
        "            ?: throw SerializationException(\"{kt_name} requires JSON\")"
    );
    let _ = writeln!(
        out,
        "        val innerObj = jsonEncoder.json.encodeToJsonElement({union_kt}.serializer(), value.{union_field}).jsonObject"
    );
    let _ = writeln!(
        out,
        "        val merged = LinkedHashMap<String, JsonElement>(innerObj.size + {})",
        fields.len()
    );
    for f in &fields {
        let encode_rhs = match &f.ty {
            KtType::String | KtType::Long | KtType::Int | KtType::Boolean | KtType::Double => {
                "JsonPrimitive(it)".to_string()
            }
            KtType::Ref { kt_name: ref_kt, .. } => {
                format!("jsonEncoder.json.encodeToJsonElement({ref_kt}.serializer(), it)")
            }
            KtType::List(_) => {
                return Err(format!("Unsupported list field {} in allOf {schema_name}", f.name));
            }
        };
        if f.nullable {
            let _ = writeln!(
                out,
                "        value.{}.let {{ if (it != null) merged[\"{}\"] = {encode_rhs} }}",
                f.name, f.name
            );
        } else {
            let _ = writeln!(
                out,
                "        value.{}.let {{ merged[\"{}\"] = {encode_rhs} }}",
                f.name, f.name
            );
        }
    }
    let _ = writeln!(out, "        merged.putAll(innerObj)");
    let _ = writeln!(out, "        jsonEncoder.encodeJsonElement(JsonObject(merged))");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out);
    Ok(())
}

pub fn render_kotlin_protocol_models(doc: &Value) -> Result<String, String> {
    let schemas = doc
        .get("components")
        .and_then(|c| c.get("schemas"))
        .and_then(Value::as_object)
        .ok_or_else(|| "OpenAPI document missing components.schemas".to_string())?;

    let active_names = collect_mobile_schemas(doc);
    let mut active_schemas: BTreeMap<String, &Value> = BTreeMap::new();
    for name in active_names {
        let schema = schemas
            .get(&name)
            .ok_or_else(|| format!("Referenced schema {name} missing"))?;
        active_schemas.insert(name, schema);
    }

    let mut out = String::new();
    let _ = writeln!(out, "// Generated by orch-codegen. Do not edit manually.");
    let _ = writeln!(out, "@file:OptIn(ExperimentalSerializationApi::class)");
    let _ = writeln!(out);
    let _ = writeln!(out, "package com.orch.app.model");
    let _ = writeln!(out);
    let _ = writeln!(out, "import kotlinx.serialization.ExperimentalSerializationApi");
    let _ = writeln!(out, "import kotlinx.serialization.KSerializer");
    let _ = writeln!(out, "import kotlinx.serialization.SerialName");
    let _ = writeln!(out, "import kotlinx.serialization.Serializable");
    let _ = writeln!(out, "import kotlinx.serialization.SerializationException");
    let _ = writeln!(out, "import kotlinx.serialization.descriptors.SerialDescriptor");
    let _ = writeln!(out, "import kotlinx.serialization.descriptors.buildClassSerialDescriptor");
    let _ = writeln!(out, "import kotlinx.serialization.encoding.Decoder");
    let _ = writeln!(out, "import kotlinx.serialization.encoding.Encoder");
    let _ = writeln!(out, "import kotlinx.serialization.json.JsonClassDiscriminator");
    let _ = writeln!(out, "import kotlinx.serialization.json.JsonDecoder");
    let _ = writeln!(out, "import kotlinx.serialization.json.JsonElement");
    let _ = writeln!(out, "import kotlinx.serialization.json.JsonEncoder");
    let _ = writeln!(out, "import kotlinx.serialization.json.JsonNull");
    let _ = writeln!(out, "import kotlinx.serialization.json.JsonObject");
    let _ = writeln!(out, "import kotlinx.serialization.json.JsonPrimitive");
    let _ = writeln!(out, "import kotlinx.serialization.json.boolean");
    let _ = writeln!(out, "import kotlinx.serialization.json.booleanOrNull");
    let _ = writeln!(out, "import kotlinx.serialization.json.int");
    let _ = writeln!(out, "import kotlinx.serialization.json.intOrNull");
    let _ = writeln!(out, "import kotlinx.serialization.json.jsonObject");
    let _ = writeln!(out, "import kotlinx.serialization.json.jsonPrimitive");
    let _ = writeln!(out, "import kotlinx.serialization.json.long");
    let _ = writeln!(out, "import kotlinx.serialization.json.longOrNull");
    let _ = writeln!(out);

    let _ = writeln!(out, "@Serializable");
    let _ = writeln!(out, "enum class AttachmentModality {{");
    let _ = writeln!(out, "    @SerialName(\"text\") TEXT,");
    let _ = writeln!(out, "    @SerialName(\"image\") IMAGE,");
    let _ = writeln!(out, "    @SerialName(\"file\") FILE,");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out);

    for (schema_name, schema) in &active_schemas {
        let kt_name = kt_schema_name(schema_name, schema);
        if is_enum_schema(schema) {
            render_enum(&mut out, &kt_name, schema)?;
        } else if is_one_of_schema(schema) {
            render_one_of_union(&mut out, schema_name, &kt_name, schema, schemas)?;
        } else if schema.get("allOf").and_then(Value::as_array).is_some() {
            render_all_of_flattened(&mut out, schema_name, &kt_name, schema, schemas)?;
        } else {
            render_data_class(&mut out, schema_name, &kt_name, schema, schemas)?;
        }
    }

    let _ = writeln!(out, "private fun JsonObject.requireString(key: String): String =");
    let _ = writeln!(
        out,
        "    this[key]?.jsonPrimitive?.content ?: throw SerializationException(\"Missing $key\")"
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "private fun JsonObject.optionalString(key: String): String? {{");
    let _ = writeln!(out, "    val prim = this[key]?.jsonPrimitive ?: return null");
    let _ = writeln!(out, "    return if (prim.isString) prim.content else null");
    let _ = writeln!(out, "}}");
    Ok(out)
}
