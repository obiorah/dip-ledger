// Prints the commit this is built from, for the release tag of error reports (NFR-13). In an image's build there is no
// git and no history, only the few files of .git that .dockerignore lets in. Without them it prints "unknown".
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const git = resolve(dirname(fileURLToPath(import.meta.url)), '../.git');
const read = (path) => {
  try {
    return readFileSync(resolve(git, path), 'utf8').trim();
  } catch {
    return '';
  }
};
const head = read('HEAD');
const ref = /^ref: (refs\/heads\/[\w./-]+)$/.exec(head)?.[1];
const packed =
  ref &&
  read('packed-refs')
    .split('\n')
    .find((line) => line.endsWith(` ${ref}`));
const commit = ref ? read(ref) || (packed ?? '') : head;
console.log(/^[0-9a-f]{40}/.test(commit) ? commit.slice(0, 12) : 'unknown');
