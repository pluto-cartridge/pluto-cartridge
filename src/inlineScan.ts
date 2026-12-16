/**
 * When the running icon asks the engine to find the page's form. The engine walks the page, so it runs only on demand
 * (a focus on a text box) and its answer is kept until the page changes. The page's changes are watched only once a
 * form was found there: a page without one is never scanned on mutations, only looked at again on a later focus, and
 * at most once every `RESCAN_MS`.
 */

/** A later focus on a page with no recognised form looks again only after this long (sites render forms late). */
export const RESCAN_MS = 500;

export interface LazyScanDeps<T> {
	/** Runs the engine. */
	locate(): T;
	/** Whether a result holds anything the icon can sit on. */
	found(value: T): boolean;
	/** Starts watching the page for re-renders (MutationObserver). */
	watch(): void;
	unwatch(): void;
	now(): number;
}

export class LazyScan<T> {
	private value: T | null = null;
	private at = 0;
	private watching = false;

	constructor(private readonly deps: LazyScanDeps<T>) {}

	/** The located form; the engine runs only when nothing is kept. */
	current(): T {
		if (this.value === null) {
			const value = this.deps.locate();
			this.value = value;
			this.at = this.deps.now();
			if (!this.watching && this.deps.found(value)) {
				this.watching = true;
				this.deps.watch();
			}
			return value;
		}
		return this.value;
	}

	/** The page changed (a re-render, a Fill, a new config): the next use locates again. */
	invalidate(): void {
		this.value = null;
	}

	/** A new focus on a text box: where nothing was found, the site may have drawn its form since; look again. */
	focused(): void {
		if (this.value === null || this.deps.found(this.value)) return;
		if (this.deps.now() - this.at >= RESCAN_MS) this.value = null;
	}

	isWatching(): boolean {
		return this.watching;
	}

	stop(): void {
		this.value = null;
		if (!this.watching) return;
		this.watching = false;
		this.deps.unwatch();
	}
}
