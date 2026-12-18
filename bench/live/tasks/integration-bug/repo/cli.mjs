import { readFileSync } from "node:fs";
import { csvToObjects } from "./convert.mjs";
const file = process.argv[2];
if (!file) {
	console.error("usage: node cli.mjs <file.csv>");
	process.exit(2);
}
console.log(JSON.stringify(csvToObjects(readFileSync(file, "utf8")), null, 2));
