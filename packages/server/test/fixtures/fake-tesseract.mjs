// Stands in for the tesseract binary: checks the arguments it is given and
// prints TSV the way `tesseract <image> stdout ... tsv` does.
import { existsSync } from 'node:fs';
const args = process.argv.slice(2);
const sleep = args[0]?.startsWith('--sleep=') ? Number(args.shift().slice(8)) : 0;
if (args[0] === '--version') {
  console.log('tesseract 5.5.0 (fake)');
  process.exit(0);
}
if (sleep) await new Promise((r) => setTimeout(r, sleep));
const [image, out, l, langs] = args;
if (!existsSync(image) || out !== 'stdout' || l !== '-l' || args[args.length - 1] !== 'tsv') {
  console.error('bad arguments: ' + JSON.stringify(args));
  process.exit(2);
}
const rows = [
  'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
  '5\t1\t1\t1\t1\t1\t40\t60\t300\t40\t95\tTaranmış',
  '5\t1\t1\t1\t1\t2\t360\t60\t260\t40\t93\tsayfa',
  `5\t1\t1\t1\t1\t3\t640\t60\t200\t40\t90\t${langs.replace('+', '-')}`,
];
process.stdout.write(rows.join('\n') + '\n');
