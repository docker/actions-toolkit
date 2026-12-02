/**
 * Copyright 2026 actions-toolkit authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {load, YAMLException} from 'js-yaml';
import * as core from '@actions/core';

export interface RegistryIdentityConfig {
  awsEcr?: {
    registry: string;
    roleToAssume: string;
    region: string;
    accountIDs: string;
  };
  gcpWif?: {
    registry: string;
    workloadIdentityProvider: string;
    serviceAccount: string;
    projectId: string;
    expiresIn?: number;
  };
  dockerhubOidc?: {
    registry: string;
    username: string;
    connectionID: string;
    expiresIn?: number;
    scope: string;
  };
  azureAcr?: {
    registry: string;
    clientId: string;
    tenantId: string;
    subscriptionId: string;
  };
  chainguard?: {
    identity: string;
    apkHost: string;
    librariesHost: string;
  };
  jfrog?: {
    registry: string;
    url: string;
    oidcProviderName: string;
    oidcAudience: string;
  };
}

// Parses github-builder keyless registry identity configuration
export class RegistryIdentities {
  public static parse(input: string): RegistryIdentityConfig {
    if (!input.trim()) {
      return {};
    }

    let parsed: unknown;
    try {
      parsed = load(input);
    } catch (err) {
      // Do not include YAML excerpts or tag/alias names in diagnostics.
      const location = err instanceof YAMLException && err.mark ? ` at line ${err.mark.line + 1}, column ${err.mark.column + 1}` : '';
      RegistryIdentities.fail(`Failed to parse YAML${location}`);
    }
    if (parsed === null || parsed === undefined) {
      core.info('Registry identities input is empty after parsing; disabling registry identity outputs');
      return {};
    }

    const result: RegistryIdentityConfig = {};
    const entries = Array.isArray(parsed) ? parsed : [parsed];
    if (entries.length === 0) {
      core.info('No registry identity entries parsed; disabling registry identity outputs');
      return result;
    }

    core.info(`Validating ${entries.length} registry identity ${entries.length === 1 ? 'entry' : 'entries'}`);
    entries.forEach((entry, index) => {
      const location = `registry-identities[${index}]`;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        RegistryIdentities.fail(`${location} must be an object`);
      }
      const requireString = (key: string): string => {
        const value = entry[key];
        if (typeof value !== 'string' || !value.trim()) {
          RegistryIdentities.fail(`${location}.${key} must be a non-empty string`);
        }
        return value.trim();
      };
      const optionalString = (key: string, fallback: string): string => (Object.prototype.hasOwnProperty.call(entry, key) ? requireString(key) : fallback);
      const type = requireString('type');
      const validateKeys = (keys: Array<string>): void => {
        for (const key of Object.keys(entry)) {
          if (!keys.includes(key)) {
            RegistryIdentities.fail(`${location}.${key} is not supported for ${type}`);
          }
        }
      };
      switch (type) {
        case 'aws-ecr':
          validateKeys(['type', 'registry', 'role-to-assume', 'region', 'account_ids']);
          if (result.awsEcr) {
            RegistryIdentities.fail('only one aws-ecr registry identity is supported');
          }
          result.awsEcr = {
            registry: requireString('registry'),
            roleToAssume: requireString('role-to-assume'),
            region: requireString('region'),
            accountIDs: optionalString('account_ids', '')
          };
          break;
        case 'gcp-wif':
          validateKeys(['type', 'registry', 'workload_identity_provider', 'service_account', 'project_id', 'expires_in']);
          if (result.gcpWif) {
            RegistryIdentities.fail('only one gcp-wif registry identity is supported');
          }
          result.gcpWif = {
            registry: requireString('registry'),
            workloadIdentityProvider: requireString('workload_identity_provider'),
            serviceAccount: requireString('service_account'),
            projectId: optionalString('project_id', '')
          };
          if (Object.prototype.hasOwnProperty.call(entry, 'expires_in')) {
            const expiresIn = entry.expires_in;
            if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 43200) {
              RegistryIdentities.fail(`${location}.expires_in must be an integer between 1 and 43200 seconds`);
            }
            result.gcpWif.expiresIn = expiresIn;
          }
          break;
        case 'dockerhub':
          validateKeys(['type', 'registry', 'username', 'connection_id', 'expires_in', 'scope']);
          if (result.dockerhubOidc) {
            RegistryIdentities.fail('only one dockerhub registry identity is supported');
          }
          result.dockerhubOidc = {
            registry: optionalString('registry', 'docker.io'),
            username: requireString('username'),
            connectionID: requireString('connection_id'),
            scope: optionalString('scope', '')
          };
          if (Object.prototype.hasOwnProperty.call(entry, 'expires_in')) {
            const expiresIn = entry.expires_in;
            if (!Number.isInteger(expiresIn) || expiresIn < 300 || expiresIn > 21600) {
              RegistryIdentities.fail(`${location}.expires_in must be an integer between 300 and 21600 seconds`);
            }
            result.dockerhubOidc.expiresIn = expiresIn;
          }
          break;
        case 'azure-acr':
          validateKeys(['type', 'registry', 'client_id', 'tenant_id', 'subscription_id']);
          if (result.azureAcr) {
            RegistryIdentities.fail('only one azure-acr registry identity is supported');
          }
          result.azureAcr = {
            registry: requireString('registry'),
            clientId: requireString('client_id'),
            tenantId: requireString('tenant_id'),
            subscriptionId: requireString('subscription_id')
          };
          break;
        case 'chainguard':
          validateKeys(['type', 'identity', 'apk_host', 'libraries_host']);
          if (result.chainguard) {
            RegistryIdentities.fail('only one chainguard registry identity is supported');
          }
          result.chainguard = {
            identity: requireString('identity'),
            apkHost: optionalString('apk_host', 'apk.cgr.dev'),
            librariesHost: optionalString('libraries_host', 'libraries.cgr.dev')
          };
          break;
        case 'jfrog':
          validateKeys(['type', 'registry', 'url', 'oidc_provider_name', 'oidc_audience']);
          if (result.jfrog) {
            RegistryIdentities.fail('only one jfrog registry identity is supported');
          }
          result.jfrog = {
            registry: requireString('registry'),
            url: requireString('url'),
            oidcProviderName: requireString('oidc_provider_name'),
            oidcAudience: optionalString('oidc_audience', '')
          };
          break;
        default:
          RegistryIdentities.fail(`${location}.type has unsupported provider ${type}`);
      }
    });
    return result;
  }

  private static fail(message: string): never {
    throw new Error(`Invalid registry-identities input: ${message}`);
  }
}
