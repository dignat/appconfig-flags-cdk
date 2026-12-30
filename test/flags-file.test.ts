import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

// Checks flags/flags.json against the rules of the AppConfig feature flags schema that AppConfig enforces
// when the init Lambda creates a hosted version. A mistake here otherwise only shows up as a failed deploy.
// Schema: https://docs.aws.amazon.com/appconfig/latest/userguide/appconfig-type-reference-feature-flags.html

type Constraints = { type: string; [key: string]: unknown };
type FlagDefinition = { attributes?: Record<string, { constraints?: Constraints }> };

const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'flags', 'flags.json'), 'utf8')) as {
  version: string;
  flags: Record<string, FlagDefinition>;
  values: Record<string, Record<string, unknown>>;
};

// Keys each constraint type may have; the schema sets additionalProperties: false
const ALLOWED_CONSTRAINTS: Record<string, string[]> = {
  string: ['type', 'required', 'pattern', 'enum'],
  number: ['type', 'required', 'minimum', 'maximum'],
  array: ['type', 'required', 'elements'],
  boolean: ['type', 'required'],
};

// Flag and attribute names must match ^[a-z][a-zA-Z\d_-]{0,63}$
const NAME = /^[a-z][a-zA-Z\d_-]{0,63}$/;

const attributes = Object.entries(doc.flags).flatMap(([flag, def]) =>
  Object.entries(def.attributes ?? {}).map(([name, attr]) => ({ flag, name, constraints: attr.constraints })),
);

describe('flags/flags.json', () => {
  it('has version 1', () => {
    expect(doc.version).toBe('1');
  });

  it('uses valid flag and attribute names', () => {
    for (const flag of Object.keys(doc.flags)) expect(flag).toMatch(NAME);
    for (const { name } of attributes) expect(name).toMatch(NAME);
  });

  it('uses only the constraint keys the schema allows for each type', () => {
    for (const { flag, name, constraints } of attributes) {
      if (!constraints) continue;
      const allowed = ALLOWED_CONSTRAINTS[constraints.type];
      expect(allowed, `${flag}.${name}: unknown type ${constraints.type}`).toBeDefined();
      const extra = Object.keys(constraints).filter((key) => !allowed.includes(key));
      expect(extra, `${flag}.${name}: keys not allowed for type ${constraints.type}`).toEqual([]);
      // A string attribute may have a pattern or an enum, not both
      expect('pattern' in constraints && 'enum' in constraints, `${flag}.${name}: pattern and enum`).toBe(false);
    }
  });

  it('gives every flag a value with enabled, and values that meet the constraints', () => {
    for (const [flag, def] of Object.entries(doc.flags)) {
      const value = doc.values[flag];
      expect(value, `${flag}: missing value`).toBeDefined();
      expect(typeof value.enabled, `${flag}.enabled`).toBe('boolean');
      for (const [name, { constraints }] of Object.entries(def.attributes ?? {})) {
        if (!constraints) continue;
        const v = value[name];
        if (v === undefined) {
          expect(constraints.required, `${flag}.${name}: required but missing`).not.toBe(true);
          continue;
        }
        if (constraints.type === 'string') {
          expect(typeof v, `${flag}.${name}`).toBe('string');
          if (typeof constraints.pattern === 'string') expect(v).toMatch(new RegExp(constraints.pattern));
        }
        if (constraints.type === 'number') {
          expect(typeof v, `${flag}.${name}`).toBe('number');
          if (typeof constraints.minimum === 'number') expect(v).toBeGreaterThanOrEqual(constraints.minimum);
          if (typeof constraints.maximum === 'number') expect(v).toBeLessThanOrEqual(constraints.maximum);
        }
      }
    }
  });
});
