/**
 * node app/bundle-check.js, from `bmuster-server` before it installs or switches to a release
 * (SPEC-SERVER-INSTALL I21, I22): that Node started at all shows its libraries are there; this
 * loads the two native modules too. It reads no settings and touches no files.
 */
import { hash } from '@node-rs/argon2';
import Database from 'better-sqlite3';

const database = new Database(':memory:');
database.prepare('select 1').get();
database.close();
await hash('bundle check');
