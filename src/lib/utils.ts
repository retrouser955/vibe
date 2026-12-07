import { getInnertube } from "discord-player-youtubei";
import { YTNodes } from "youtubei.js";

function extractThumbnail(thumbnails: YTNodes.CompactVideo["rich_thumbnail"]) {
	if (Array.isArray(thumbnails)) {
		return thumbnails[0]?.url as string;
	}
	return undefined;
}

export async function getVideoAnimatedThumbnail(term: string, videoId?: string) {
	const tube = await getInnertube();
	const results = await tube.search(term, {
		type: "video",
	});

	const videos = results.videos.filterType(YTNodes.Video, YTNodes.CompactVideo);

	if (videoId) {
		const exactMatch = videos.find((vid) => vid.video_id === videoId);
		const thumb = exactMatch?.rich_thumbnail;
		if (!thumb) return;
		return extractThumbnail(thumb);
	}

	return extractThumbnail(videos[0]?.rich_thumbnail);
}
