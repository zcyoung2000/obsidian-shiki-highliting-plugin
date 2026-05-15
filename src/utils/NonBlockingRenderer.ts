/**
 * 非阻塞渲染器
 *
 * 使用时间切片技术，将大任务分解成小块，避免阻塞主线程
 *
 * 原理：
 * 1. 将任务队列按优先级排序
 * 2. 每次执行一小批任务
 * 3. 使用 setTimeout(0) 让出控制权，允许浏览器处理其他事件
 */

export interface RenderTask<T> {
	priority: number; // 优先级，越大越优先
	execute: () => Promise<T> | T;
}

export class NonBlockingRenderer {
	private queue: RenderTask<any>[] = [];
	private processing = false;
	private readonly chunkSize: number;
	private readonly delay: number;

	constructor(chunkSize = 5, delay = 0) {
		this.chunkSize = chunkSize; // 每批处理的任务数
		this.delay = delay; // 批次之间的延迟（毫秒）
	}

	/**
	 * 添加任务到队列
	 */
	add<T>(task: RenderTask<T>): void {
		this.queue.push(task);
		// 按优先级排序（大的在前）
		this.queue.sort((a, b) => b.priority - a.priority);
	}

	/**
	 * 添加多个任务
 */
	addAll<T>(tasks: RenderTask<T>[]): void {
		this.queue.push(...tasks);
		this.queue.sort((a, b) => b.priority - a.priority);
	}

	/**
	 * 处理队列中的任务
	 */
	async process(): Promise<void> {
		if (this.processing || this.queue.length === 0) {
			return;
		}

		this.processing = true;

		while (this.queue.length > 0) {
			const startTime = performance.now();

			// 处理一小批任务
			let processed = 0;
			while (this.queue.length > 0 && processed < this.chunkSize) {
				// 检查是否超过时间预算（每批最多 16ms，即一帧）
				if (performance.now() - startTime > 16) {
					break;
				}

				const task = this.queue.shift()!;
				try {
					await task.execute();
				} catch (e) {
					console.error('NonBlockingRenderer: Task execution failed:', e);
				}
				processed++;
			}

			// 如果还有任务，让出控制权
			if (this.queue.length > 0) {
				await this.yield();
			}
		}

		this.processing = false;
	}

	/**
	 * 让出控制权，允许浏览器处理其他事件
	 */
	private async yield(): Promise<void> {
		if (this.delay > 0) {
			await new Promise(resolve => setTimeout(resolve, this.delay));
		} else {
			// 使用 scheduler.postTask 如果可用，否则降级到 setTimeout
			if ('scheduler' in window && 'postTask' in (window as any).scheduler) {
				await (window as any).scheduler.postTask(() => {}, { priority: 'background' });
			} else {
				await new Promise(resolve => setTimeout(resolve, 0));
			}
		}
	}

	/**
	 * 清空队列
	 */
	clear(): void {
		this.queue = [];
	}

	/**
	 * 获取队列大小
	 */
	get size(): number {
		return this.queue.length;
	}

	/**
	 * 是否正在处理
	 */
	get isProcessing(): boolean {
		return this.processing;
	}
}

/**
 * 计算代码块的优先级
 *
 * 可见区域优先级最高，距离可见区域越近优先级越高
 */
export function calculateBlockPriority(
	blockFrom: number,
	blockTo: number,
	viewportFrom: number,
	viewportTo: number
): number {
	// 完全在视口内
	if (blockFrom >= viewportFrom && blockTo <= viewportTo) {
		return 100;
	}

	// 部分在视口内
	if (blockFrom < viewportTo && blockTo > viewportFrom) {
		return 80;
	}

	// 在视口上方
	if (blockTo <= viewportFrom) {
		return 50 - Math.min(50, (viewportFrom - blockTo) / 100);
	}

	// 在视口下方
	if (blockFrom >= viewportTo) {
		return 50 - Math.min(50, (blockFrom - viewportTo) / 100);
	}

	return 0;
}

/**
 * 批处理处理器
 *
 * 将数组分成小块，逐块处理
 */
export async function processInChunks<T, R>(
	items: T[],
	processor: (item: T) => R | Promise<R>,
	chunkSize = 10,
	delay = 0
): Promise<R[]> {
	const results: R[] = [];

	for (let i = 0; i < items.length; i += chunkSize) {
		const chunk = items.slice(i, i + chunkSize);
		const chunkResults = await Promise.all(chunk.map(processor));
		results.push(...chunkResults);

		// 让出控制权
		if (i + chunkSize < items.length) {
			if (delay > 0) {
				await new Promise(resolve => setTimeout(resolve, delay));
			} else {
				await new Promise(resolve => setTimeout(resolve, 0));
			}
		}
	}

	return results;
}
