export class Emitter {
	#handlers = new Map();

	on(event, fn) {
		const list = this.#handlers.get(event) ?? [];
		list.push({ fn, once: false });
		this.#handlers.set(event, list);
		return () => this.off(event, fn);
	}

	once(event, fn) {
		const list = this.#handlers.get(event) ?? [];
		list.push({ fn, once: true });
		this.#handlers.set(event, list);
		return () => this.off(event, fn);
	}

	off(event, fn) {
		const list = this.#handlers.get(event);
		if (!list) return;
		const i = list.findIndex((h) => h.fn === fn);
		if (i >= 0) list.splice(i, 1);
	}

	emit(event, ...args) {
		const list = this.#handlers.get(event);
		if (!list) return 0;
		let n = 0;
		for (const h of list) {
			h.fn(...args);
			if (h.once) this.off(event, h.fn);
			n++;
		}
		return n;
	}
}
