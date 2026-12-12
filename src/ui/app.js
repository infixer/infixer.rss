// 記事の一覧を少し便利にする。JS が無くてもフォームで同じことができる
// j / k：次・前の記事、o：開く、m：既読・未読

const items = () => [...document.querySelectorAll(".item")];
const countBadge = document.querySelector(".site-header .count");

function adjustCount(delta) {
	if (!countBadge) return;
	const next = Math.max(0, Number(countBadge.textContent) + delta);
	countBadge.textContent = String(next);
}

/** 記事の既読・未読を変え、画面にも反映する */
async function setRead(item, read) {
	const isRead = item.classList.contains("is-read");
	if (isRead === read) return;
	item.classList.toggle("is-read", read);
	const button = item.querySelector("[data-toggle-read] button");
	if (button) {
		button.value = read ? "0" : "1";
		button.setAttribute("aria-pressed", String(read));
	}
	adjustCount(read ? -1 : 1);
	const body = new FormData();
	body.set("read", read ? "1" : "0");
	try {
		const response = await fetch(`/items/${item.dataset.id}/read`, {
			method: "POST",
			body,
			headers: { "x-requested-with": "fetch" },
			keepalive: true,
		});
		if (!response.ok) throw new Error(String(response.status));
	} catch {
		// 戻す
		item.classList.toggle("is-read", isRead);
		if (button) {
			button.value = isRead ? "0" : "1";
			button.setAttribute("aria-pressed", String(isRead));
		}
		adjustCount(read ? 1 : -1);
	}
}

// 開いたら既読（中クリック・Cmd クリックも）
function onOpen(event) {
	const link = event.target.closest("[data-open]");
	if (!link) return;
	if (event.type === "auxclick" && event.button !== 1) return;
	const item = link.closest(".item");
	if (item) {
		select(item, false);
		void setRead(item, true);
	}
}
document.addEventListener("click", onOpen);
document.addEventListener("auxclick", onOpen);

// 既読・未読のボタンはページを移らずに
document.addEventListener("submit", (event) => {
	const form = event.target.closest("[data-toggle-read]");
	if (!form) return;
	event.preventDefault();
	const item = form.closest(".item");
	if (item) void setRead(item, !item.classList.contains("is-read"));
});

// ---------------------------------------------------------------- キーボード

let current = null;

function select(item, focus = true) {
	current?.classList.remove("is-current");
	current = item;
	if (!item) return;
	item.classList.add("is-current");
	if (focus) {
		item.focus({ preventScroll: true });
		item.scrollIntoView({
			block: "nearest",
			behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
		});
	}
}

function move(step) {
	const list = items();
	if (list.length === 0) return;
	const index = current ? list.indexOf(current) : -1;
	const next =
		index === -1
			? step > 0
				? 0
				: list.length - 1
			: Math.min(list.length - 1, Math.max(0, index + step));
	select(list[next]);
}

document.addEventListener("keydown", (event) => {
	if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
	const target = event.target;
	if (
		target instanceof HTMLElement &&
		(target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
	)
		return;
	switch (event.key) {
		case "j":
			move(1);
			break;
		case "k":
			move(-1);
			break;
		case "o": {
			const link = current?.querySelector("[data-open]");
			if (!link) return;
			window.open(link.href, "_blank", "noopener,noreferrer");
			void setRead(current, true);
			break;
		}
		case "m":
			if (!current) return;
			void setRead(current, !current.classList.contains("is-read"));
			break;
		default:
			return;
	}
	event.preventDefault();
});

// フォーカスが記事の中に移ったら、その記事を「今の記事」にする（Tab で移ったときなど）
document.addEventListener("focusin", (event) => {
	const item = event.target instanceof Element ? event.target.closest(".item") : null;
	if (item && item !== current) select(item, false);
});

// ---------------------------------------------------------------- 読めない画像は隠す

function hideBroken(img) {
	img.hidden = true;
}
for (const img of document.querySelectorAll(".item-image")) {
	if (img.complete && img.naturalWidth === 0) hideBroken(img);
}
document.addEventListener(
	"error",
	(event) => {
		if (event.target instanceof HTMLImageElement && event.target.matches(".item-image"))
			hideBroken(event.target);
	},
	true,
);
