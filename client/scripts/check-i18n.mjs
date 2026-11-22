import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const catalogs = Object.fromEntries(['en', 'ru', 'uz'].map((lang) => [lang, JSON.parse(fs.readFileSync(`src/locales/${lang}.json`, 'utf8'))]));
const errors = [];
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(',');
for (const key of Object.keys(catalogs.en)) {
  for (const lang of ['ru', 'uz']) {
    if (!catalogs[lang][key]) errors.push(`${lang}: missing ${key}`);
    else if (placeholders(catalogs[lang][key]) !== placeholders(key)) errors.push(`${lang}: placeholders differ for ${key}`);
  }
}
function check(file) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  function walk(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't' && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      if (!(node.arguments[0].text in catalogs.en)) errors.push(`${file}: missing key ${node.arguments[0].text}`);
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
}
function visit(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) visit(file);
    else if (/\.tsx?$/.test(file)) check(file);
  }
}
visit('src');
if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
else console.log(`Translations checked: ${Object.keys(catalogs.en).length} messages in en, ru and uz.`);
