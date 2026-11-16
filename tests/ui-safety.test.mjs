import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
const read=x=>readFileSync(new URL('../public/'+x,import.meta.url),'utf8');
test('admin UI does not expose a default admin secret',()=>{const page=read('index.html');assert.match(page,/id="demo-key"/);assert.match(page,/headers:H\(\)/);assert.doesNotMatch(page,/const K='local-dev-key'/);assert.doesNotMatch(page,/x-demo-admin-key':'local-dev-key'/)});

