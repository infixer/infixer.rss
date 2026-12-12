// Vite の ?raw（ファイルの中身を文字列で読み込む）
declare module "*?raw" {
	const text: string;
	export default text;
}

interface ImportMetaEnv {
	readonly DEV: boolean;
}
interface ImportMeta {
	readonly env: ImportMetaEnv;
}
