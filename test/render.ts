// Reads render.yaml as Render does: the settings with which each service starts.
import { readFileSync } from 'node:fs';

import { parse } from 'yaml';

/** What a person types, by its name. */
export type Asked = Record<string, string>;

interface Variable {
  key: string;
  value?: string;
  sync?: false;
  generateValue?: true;
  fromGroup?: string;
  fromService?: { name: string; envVarKey: string };
}
interface File {
  envVarGroups: { name: string; envVars: Variable[] }[];
  services: {
    type: 'web' | 'worker' | 'cron';
    name: string;
    plan: string;
    dockerCommand?: string;
    autoDeployTrigger: string;
    envVars: Variable[];
  }[];
}

export interface RenderService {
  type: 'web' | 'worker' | 'cron';
  name: string;
  /** Such as 512 or 2048. */
  megabytes: number;
  command: string[];
  deploys: string;
  /** What a person types at this service. */
  typed: string[];
  settings: Record<string, string>;
}

const found = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`render.yaml: there is no ${what}`);
  return value;
};

export function readServices(asked: Asked, makeSecret: () => string): RenderService[] {
  const file = parse(readFileSync(new URL('../render.yaml', import.meta.url), 'utf8')) as File;
  const known = new Map<string, string>();

  /** A value of its own, or one that another service has. */
  function valueOf(service: string, key: string): string {
    const name = `${service} ${key}`;
    const value = known.get(name) ?? make(service, key);
    known.set(name, value);
    return value;
  }
  function make(service: string, key: string): string {
    // Each web service has these at Render without asking for them.
    if (key === 'RENDER_EXTERNAL_URL') return `https://${service}.onrender.com`;
    const { envVars } = found(
      file.services.find(({ name }) => name === service),
      service,
    );
    const variable = found(
      envVars.find((one) => one.key === key),
      `${key} in ${service}`,
    );
    if (variable.value !== undefined) return variable.value;
    if (variable.generateValue) return makeSecret();
    if (variable.fromService) {
      return valueOf(variable.fromService.name, variable.fromService.envVarKey);
    }
    return found(asked[key], `value for ${key}`);
  }

  return file.services.map(({ type, name, plan, dockerCommand, autoDeployTrigger, envVars }) => {
    const settings: Record<string, string> = { RENDER_GIT_COMMIT: 'c0ff33' };
    for (const { key, fromGroup } of envVars) {
      if (fromGroup === undefined) settings[key] = valueOf(name, key);
      const group = file.envVarGroups.find((one) => one.name === fromGroup);
      for (const { key: shared, value } of group?.envVars ?? []) {
        settings[shared] = found(value, shared);
      }
    }
    const [, size = '', unit] = /(\d+)(mb|g)$/.exec(plan) ?? [];
    return {
      type,
      name,
      megabytes: Number(size) * (unit === 'g' ? 1_024 : 1),
      command: dockerCommand?.split(' ') ?? [],
      deploys: autoDeployTrigger,
      typed: envVars.filter(({ sync }) => sync === false).map(({ key }) => key),
      settings,
    };
  });
}
