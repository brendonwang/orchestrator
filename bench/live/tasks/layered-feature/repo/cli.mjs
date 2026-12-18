import { openStore } from "./src/store.mjs";
import { createService } from "./src/service.mjs";

const [db, cmd, ...args] = process.argv.slice(2);
const svc = createService(openStore(db));
const out = (v) => console.log(JSON.stringify(v));
try {
	if (cmd === "add") out(svc.addItem({ sku: args[0], name: args[1], qty: Number(args[2]) }));
	else if (cmd === "list") out(svc.list());
	else if (cmd === "adjust") out(svc.adjust(args[0], Number(args[1])));
	else if (cmd === "show") out(svc.getItem(args[0]));
	else {
		console.error(`unknown command: ${cmd}`);
		process.exit(2);
	}
} catch (err) {
	console.error(`${err.name}: ${err.message}`);
	process.exit(1);
}
