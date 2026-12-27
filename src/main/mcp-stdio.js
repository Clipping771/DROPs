'use strict';

const spawn = require('cross-spawn');
const { PassThrough } = require('node:stream');
const { getDefaultEnvironment } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { ReadBuffer, serializeMessage } = require('@modelcontextprotocol/sdk/shared/stdio.js');
const { withCapturedStdio, killTree } = require('./shell');

// The SDK's stdio transport does not accept extra inherited descriptors on Windows.
class WindowsMcpStdioTransport {
  constructor({ command, args, env, cwd }) {
    this.params = { command, args, env, cwd };
    this.stderr = new PassThrough();
    this.buffer = new ReadBuffer();
    /** @type {import('@modelcontextprotocol/sdk/shared/transport.js').Transport['onmessage']} */
    this.onmessage = undefined;
    /** @type {import('@modelcontextprotocol/sdk/shared/transport.js').Transport['onerror']} */
    this.onerror = undefined;
    /** @type {import('@modelcontextprotocol/sdk/shared/transport.js').Transport['onclose']} */
    this.onclose = undefined;
  }

  async start() {
    if (this.child) throw new Error('MCP transport already started.');
    const { command, args, env, cwd } = this.params;
    const child = this.child = withCapturedStdio((stdio) => spawn(command, args, {
      cwd, env: { ...getDefaultEnvironment(), ...env }, stdio, windowsHide: true,
    }));
    child.stderr.pipe(this.stderr);
    this.stderr.resume();
    child.stdout.on('data', (chunk) => {
      try {
        this.buffer.append(chunk);
        for (;;) {
          let message;
          // A banner or a log line on the wrong channel is no reason to end the connection: the line is passed over.
          try { message = this.buffer.readMessage(); } catch (error) { this.onerror?.(error); continue; }
          if (message === null) break;
          this.onmessage?.(message);
        }
      } catch (error) {
        this.onerror?.(error);
        void this.close();
      }
    });
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on('error', (error) => this.onerror?.(error));
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.on('error', (error) => { reject(error); this.onerror?.(error); });
      child.once('close', () => {
        this.child = null;
        this.buffer.clear();
        this.onclose?.();
      });
    });
  }

  async send(message) {
    const input = this.child?.stdin;
    if (!input?.writable) throw new Error('MCP transport is disconnected.');
    await new Promise((resolve, reject) => input.write(serializeMessage(message), (error) => error ? reject(error) : resolve(undefined)));
  }

  async close() {
    const child = this.child;
    if (!child) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        killTree(child);
        child.stdout.destroy();
        child.stderr.destroy();
        resolve(undefined);
      }, 2000);
      child.once('close', () => { clearTimeout(timer); resolve(undefined); });
      child.stdin.end();
    });
  }
}

module.exports = { WindowsMcpStdioTransport };
