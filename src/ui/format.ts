/** 日時は日本時間で出す */
const TIME_ZONE = "Asia/Tokyo";

const sameYear = new Intl.DateTimeFormat("ja-JP", {
	timeZone: TIME_ZONE,
	month: "numeric",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});
const otherYear = new Intl.DateTimeFormat("ja-JP", {
	timeZone: TIME_ZONE,
	year: "numeric",
	month: "numeric",
	day: "numeric",
});
const yearOnly = new Intl.DateTimeFormat("ja-JP", { timeZone: TIME_ZONE, year: "numeric" });

/** 今年なら「12/12 09:30」、それより前なら「2025/12/12」 */
export function formatDate(time: number, now: number): string {
	const date = new Date(time);
	return yearOnly.format(date) === yearOnly.format(new Date(now))
		? sameYear.format(date)
		: otherYear.format(date);
}

export function isoDate(time: number): string {
	return new Date(time).toISOString();
}

export function hostname(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
}
