// Generate the checked-in row types from a disposable PostgreSQL database built
// from every Supabase migration. Never point this at production for a test run.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const sql = `select json_agg(json_build_object('name',t.table_name,'columns',
  (select json_agg(json_build_object('name',c.column_name,'type',c.udt_name,'nullable',c.is_nullable,
    'defaulted',c.column_default is not null or c.is_identity = 'YES' or c.is_generated <> 'NEVER')
    order by c.ordinal_position) from information_schema.columns c
    where c.table_schema='public' and c.table_name=t.table_name)) order by t.table_name)
  from information_schema.tables t where t.table_schema='public' and t.table_type='BASE TABLE'`;
const psql = process.env.PSQL_BIN || "psql";
const query = (statement) => {
  const args = ["-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", statement];
  if (process.env.CRM_TEST_DB_URL) args.splice(0, 0, process.env.CRM_TEST_DB_URL);
  return JSON.parse(execFileSync(psql, args, { encoding: "utf8" }).trim() || "null");
};
const tables = query(sql);
const enumRows = query(`select json_agg(json_build_object('name',t.typname,'values',
  (select json_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid=t.oid)) order by t.typname)
  from pg_type t where t.typnamespace='public'::regnamespace and t.typtype='e'`) ?? [];
const enumMap = new Map(enumRows.map((row) => [row.name, row.values]));
const functions = query(`select json_agg(json_build_object('name',p.proname,'return',rt.typname,
  'setof',p.proretset,'defaults',p.pronargdefaults,'args',
  coalesce((select json_agg(json_build_object('name',coalesce(nullif(p.proargnames[i+1],''),'arg'||i),
    'type',arg_type.typname) order by i)
    from generate_series(0,p.pronargs-1) i
    join pg_type arg_type on arg_type.oid=p.proargtypes[i]),'[]'::json)) order by p.proname)
  from pg_proc p join pg_type rt on rt.oid=p.prorettype
  where p.pronamespace='public'::regnamespace and p.prokind='f' and rt.typname <> 'trigger'`) ?? [];
const typeOf = (name) => {
  if (["int2", "int4", "int8", "float4", "float8", "numeric", "money"].includes(name)) return "number";
  if (name === "bool") return "boolean";
  if (["json", "jsonb"].includes(name)) return "Json";
  if (name.startsWith("_")) return `${typeOf(name.slice(1))}[]`;
  if (enumMap.has(name)) return enumMap.get(name).map((value) => JSON.stringify(value)).join(" | ");
  if (name === "void") return "undefined";
  if (name === "record") return "Json";
  return "string";
};
const lines = [
  "// Generated from the complete local migration chain by scripts/generate-db-types.mjs.",
  "// Row, insert, and RPC shapes come from PostgreSQL; runtime clients still enforce RLS.",
  "export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];",
  "type Table<Row, Insert> = { Row: Row; Insert: Insert; Update: Partial<Insert>; Relationships: [] };",
  "export type Database = { public: { Tables: {",
];
for (const table of tables) {
  lines.push(`  ${table.name}: Table<{`);
  for (const column of table.columns) lines.push(`    ${column.name}: ${typeOf(column.type)}${column.nullable === "YES" ? " | null" : ""};`);
  lines.push("  }, {");
  for (const column of table.columns) {
    const optional = column.nullable === "YES" || column.defaulted;
    lines.push(`    ${column.name}${optional ? "?" : ""}: ${typeOf(column.type)}${column.nullable === "YES" ? " | null" : ""};`);
  }
  lines.push("  }>;");
}
lines.push("}; Views: { [_ in never]: never }; Functions: {");
const functionMap = new Map();
for (const fn of functions) {
  const args = fn.args.map((arg, index) => `${arg.name}${index >= fn.args.length - fn.defaults ? "?" : ""}: ${typeOf(arg.type)}`).join("; ");
  const signature = `{ Args: { ${args} }; Returns: ${typeOf(fn.return)}${fn.setof ? "[]" : ""} }`;
  functionMap.set(fn.name, [...(functionMap.get(fn.name) ?? []), signature]);
}
for (const [name, signatures] of functionMap) lines.push(`  ${name}: ${signatures.join(" | ")};`);
lines.push("}; Enums: {");
for (const row of enumRows) lines.push(`  ${row.name}: ${typeOf(row.name)};`);
lines.push("}; CompositeTypes: { [_ in never]: never } } };");
writeFileSync("lib/supabase/database.types.ts", `${lines.join("\n")}\n`);
