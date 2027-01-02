// Runs the compiled program of an Arduino Uno or Nano (ATmega328P, 16 MHz) without a board.
// npm i -D avr8js, then: node .drops/kits/uno_sim.mjs .pio/build/uno/firmware.hex --ms 3000 --a0 512 --press 2@1000-1200
// Prints every change of an output pin with its time, and what the serial port says. --press holds a pin LOW (a button
// with INPUT_PULLUP), --high holds it HIGH. It knows digital pins, PWM timers, analog inputs and serial; no sensors on a bus.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import { CPU, avrInstruction, AVRIOPort, portBConfig, portCConfig, portDConfig, AVRTimer, timer0Config, timer1Config, timer2Config, AVRUSART, usart0Config, AVRADC, adcConfig, PinState } from 'avr8js';

const [file, ...rest] = process.argv.slice(2);
if (!file) { console.error('usage: node uno_sim.mjs firmware.hex [--ms 3000] [--a0 0..1023] [--press pin@from-to] [--high pin@from-to] [--expect "text"]'); process.exit(2); }
let ms = 3000, expect = null; const analog = {}, holds = [];
for (let i = 0; i < rest.length; i += 2) {
  const name = rest[i].replace(/^--/, ''), value = rest[i + 1] ?? '';
  const hold = /^(\d+)@(\d+)-(\d+)$/.exec(value);
  if (name === 'ms') ms = Number(value);
  else if (name === 'expect') expect = value;
  else if (/^a[0-5]$/.test(name)) analog[name[1]] = Number(value);
  else if ((name === 'press' || name === 'high') && hold) holds.push({ pin: +hold[1], from: +hold[2], to: +hold[3], level: name === 'high' });
  else { console.error(`not understood: ${rest[i]} ${value}`); process.exit(2); }
}

const bytes = new Uint8Array(32768);
for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
  if (line[0] !== ':' || line.slice(7, 9) !== '00') continue;
  const n = parseInt(line.slice(1, 3), 16), at = parseInt(line.slice(3, 7), 16);
  for (let i = 0; i < n; i++) bytes[at + i] = parseInt(line.slice(9 + i * 2, 11 + i * 2), 16);
}
const HZ = 16e6, cpu = new CPU(new Uint16Array(bytes.buffer)), now = () => cpu.cycles / HZ * 1000;
const B = new AVRIOPort(cpu, portBConfig), C = new AVRIOPort(cpu, portCConfig), D = new AVRIOPort(cpu, portDConfig);
for (const t of [timer0Config, timer1Config, timer2Config]) new AVRTimer(cpu, t);
const adc = new AVRADC(cpu, adcConfig), serial = new AVRUSART(cpu, usart0Config, HZ);
for (const [n, v] of Object.entries(analog)) adc.channelValues[n] = v * 5 / 1024 + 0.001;
const place = (pin) => (pin < 8 ? [D, pin] : pin < 14 ? [B, pin - 8] : [C, pin - 14]);

let line = '', said = '', shown = 0; const count = {}, last = {};
const say = (text) => { if (shown++ < 200) console.log(`${now().toFixed(1).padStart(8)} ms  ${text}`); };
serial.onByteTransmit = (b) => { const c = String.fromCharCode(b); said += c; if (c === '\n') { say(`serial: ${line.trimEnd()}`); line = ''; } else line += c; };
for (const [port, first, size] of [[D, 0, 8], [B, 8, 6], [C, 14, 6]]) port.addListener(() => {
  for (let i = 0; i < size; i++) {
    const s = port.pinState(i), pin = first + i;
    if (s === PinState.InputPullUp && !holds.some((h) => h.pin === pin)) port.setPin(i, true); // nothing connected: the pull-up wins
    if (s !== PinState.High && s !== PinState.Low) continue;
    if (pin < 2 && serial.txEnable) continue; // the serial port itself
    if (last[pin] === s) continue;
    const begins = last[pin] === undefined; last[pin] = s;
    if (!begins) count[pin] = (count[pin] || 0) + 1;
    if (!begins && count[pin] <= 20) say(`pin ${pin} ${s === PinState.High ? 'HIGH' : 'LOW'}`);
  }
});
for (const h of holds) { const [p, i] = place(h.pin); p.setPin(i, !h.level); h.state = false; }
const started = Date.now();
while (now() < ms) {
  for (let i = 0; i < 2000; i++) { avrInstruction(cpu); cpu.tick(); }
  for (const h of holds) { const on = now() >= h.from && now() < h.to; if (on !== h.state) { h.state = on; const [p, i] = place(h.pin); p.setPin(i, on ? h.level : !h.level); say(`(pin ${h.pin} is ${on ? 'held' : 'let go'})`); } }
  if (Date.now() - started > 60000) { console.log('stopped after a minute of real time'); break; }
}
if (line) say(`serial: ${line}`);
console.log(`after ${now().toFixed(0)} ms: ${Object.entries(count).map(([p, n]) => `pin ${p} changed ${n} times`).join(', ') || 'no output pin changed'}; ${said.length} characters over serial`);
if (expect !== null) { const ok = said.includes(expect); console.log(ok ? `PASS: serial said "${expect}"` : `FAIL: serial never said "${expect}"`); process.exit(ok ? 0 : 1); }
