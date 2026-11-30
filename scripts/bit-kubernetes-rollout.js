'use strict';

// Operator-owned compare-and-swap adapter for Bit's rollout command.
// The artifact map must come from the trusted build pipeline.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function run(expected, desired, env = process.env, invoke = execFileSync) {
  const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  if (!revision.test(expected || '') || !revision.test(desired || '')) throw new Error('Expected two full Git revision IDs.');
  const { BIT_KUBE_CONTEXT: context, BIT_KUBE_NAMESPACE: namespace, BIT_KUBE_DEPLOYMENT: deployment,
    BIT_KUBE_CONTAINER: container, BIT_KUBE_ARTIFACTS: artifacts } = env;
  const objectName = /^[a-z0-9][a-z0-9.-]{0,252}$/;
  if (!context || !/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,252}$/.test(context)
      || ![namespace, deployment, container].every((value) => objectName.test(value || ''))
      || !artifacts || !path.isAbsolute(artifacts)) throw new Error('Configure the Kubernetes context, namespace, deployment, container and absolute artifact map.');
  const target = ['--context', context, '--namespace', namespace, '--request-timeout=15s'];
  const kubectl = (args) => invoke('kubectl', [...target, ...args], {
    encoding: 'utf8', timeout: 70_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const get = () => JSON.parse(kubectl(['get', 'deployment', deployment, '-o', 'json']));
  const status = () => kubectl(['rollout', 'status', 'deployment/' + deployment, '--timeout=45s']);
  const annotation = 'drops.dev/revision';
  const pointer = annotation.replace('/', '~1');
  const current = get();
  const template = current.spec?.template;
  const active = template?.metadata?.annotations?.[annotation];
  if (active !== expected) throw new Error('Active deployment revision differs from the expected revision.');
  if (expected === desired) {
    status();
    if (get().spec?.template?.metadata?.annotations?.[annotation] !== expected) {
      throw new Error('The deployment revision changed while waiting for readiness.');
    }
    return;
  }
  const images = JSON.parse(fs.readFileSync(artifacts, 'utf8'));
  const image = images[desired];
  if (typeof image !== 'string' || !/^[A-Za-z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error('The desired revision needs an immutable image digest in the artifact map.');
  }
  const index = template.spec?.containers?.findIndex((item) => item.name === container);
  const resourceVersion = current.metadata?.resourceVersion;
  if (!(index >= 0) || typeof resourceVersion !== 'string' || !resourceVersion) throw new Error('The deployment does not contain the configured container.');
  const patch = [
    { op: 'test', path: '/metadata/resourceVersion', value: resourceVersion },
    { op: 'test', path: '/spec/template/metadata/annotations/' + pointer, value: expected },
    { op: 'test', path: '/spec/template/spec/containers/' + index + '/name', value: container },
    { op: 'replace', path: '/spec/template/spec/containers/' + index + '/image', value: image },
    { op: 'replace', path: '/spec/template/metadata/annotations/' + pointer, value: desired },
  ];
  kubectl(['patch', 'deployment', deployment, '--type=json', '-p', JSON.stringify(patch)]);
  status();
  if (get().spec?.template?.metadata?.annotations?.[annotation] !== desired) {
    throw new Error('The deployment revision changed while waiting for rollout.');
  }
}

if (require.main === module) {
  try { run(...process.argv.slice(2, 4)); }
  catch (error) {
    // Child process diagnostics may include cluster identifiers or configuration.
    console.error(error.cmd ? 'Kubernetes rollout command failed.' : error.message);
    process.exitCode = 1;
  }
}

module.exports = { run };
