// NFR-06: a valid value for a contract, with the ids a caller of the attack chooses.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { uuidv7 } from '@dip-ledger/domain';

interface Node {
  type?: string;
  format?: string;
  pattern?: string;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  properties?: Record<string, Node>;
  items?: Node;
  prefixItems?: Node[];
  anyOf?: Node[];
  oneOf?: Node[];
  allOf?: Node[];
  minimum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  minLength?: number;
  additionalProperties?: Node | boolean;
  propertyNames?: Node;
  $ref?: string;
}

const TEXTS = [
  '1000',
  '1',
  '0',
  '2026-12-01',
  '2026-12',
  '08:00',
  'TEXT-01',
  '#112233',
  '08031234567',
  '1357',
  'A1',
];

export interface SampleOptions {
  /** The id to put in a field, by the field's name. */
  id: (field: string) => string;
  /** Which of several forms of a part to take. */
  turn: number;
}

/** Values of every field, also the optional ones, and of every kind a union names, one for each `turn`. */
export function sample(schema: z.ZodType, options: SampleOptions): unknown {
  const root = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Node & {
    $defs?: Record<string, Node>;
  };
  const make = (node: Node, field: string, depth: number): unknown => {
    if (depth > 8) return null;
    if (node.$ref) return make(root.$defs![node.$ref.split('/').pop()!]!, field, depth + 1);
    if (node.const !== undefined) return node.const;
    if (node.enum) return node.enum[options.turn % node.enum.length];
    const forms = node.anyOf ?? node.oneOf;
    if (forms) {
      const real = forms.filter((form) => form.type !== 'null');
      return make(real[options.turn % real.length] ?? {}, field, depth + 1);
    }
    if (node.allOf)
      return Object.assign({}, ...node.allOf.map((part) => make(part, field, depth + 1)));
    if (node.properties)
      return Object.fromEntries(
        Object.entries(node.properties).map(([name, part]) => [name, make(part, name, depth + 1)]),
      );
    switch (node.type) {
      case 'array':
        return node.prefixItems
          ? node.prefixItems.map((part) => make(part, field, depth + 1))
          : [make(node.items ?? {}, field.replace(/s$/, ''), depth + 1)];
      case 'object':
        return {};
      case 'boolean':
        return options.turn % 2 === 0;
      case 'integer':
      case 'number':
        return Math.max(node.minimum ?? 1, (node.exclusiveMinimum ?? 0) + 1);
      default:
        return text(node, field);
    }
  };
  const text = (node: Node, field: string): string => {
    if (node.format === 'uuid' || /(^|_)ids?$|Ids?$/.test(field)) return options.id(field);
    if (node.format === 'date-time') return new Date(Date.now() - 60_000).toISOString();
    if (node.format === 'date') return new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    if (node.format === 'email') return 'someone@example.com';
    if (node.format === 'uri') return 'https://example.com/x';
    const fits = node.pattern
      ? TEXTS.find((each) => new RegExp(node.pattern!).test(each))
      : undefined;
    return (fits ?? 'TEXT-01').padEnd(node.minLength ?? 0, 'x');
  };
  return make(root, '', 0);
}

export const freshId = () => uuidv7(Date.now() - 60_000, randomBytes(10));
