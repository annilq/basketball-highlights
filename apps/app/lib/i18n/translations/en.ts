import type { Translations } from "../types";

export const enTranslations: Translations = {
  common: {
    application: "Application",
    remove: "remove",
    shotDetection: "Shot Detection",
  },
  shotDetection: {
    title: "Basketball Shot Detection",
    subtitle:
      "Upload basketball game footage and let AI detect shots, makes, and shooting statistics.",
    uploadVideo: "Upload Video",
    uploadVideoDescription:
      "Provide a URL to a basketball game video or upload a file for shot detection analysis",
    videoUrl: "Video URL",
    videoFile: "Video File",
    detectingShots: "Detecting Shots...",
    detectionFailed: "Detection Failed",
    failedMessage: "Failed to detect shots. Please try again later.",
    detectionResults: "Detection Results",
    resultsDescription: "Shot analysis statistics from the uploaded video",
    totalAttempts: "Total Attempts",
    successfulMakes: "Successful Makes",
    shootingPercentage: "Shooting %",
    shotEventsTimeline: "Shot Events Timeline",
    timelineDescription:
      "Detailed breakdown of each detected shot with frame information",
    noShotsDetected: "No shots detected",
    noShotsMessage:
      "The video analysis did not detect any shot events. Try with a different video.",
    shot: "Shot",
    frame: "Frame",
    make: "Make",
    miss: "Miss",
    generateClip: "Generate Clip",
    dragVideoHere: "Drag and drop your video here",
    dropVideoHere: "Drop video here",
    orClickToUpload: "or click to upload",
    orDragAndDrop: "or drag and drop",
    selectVideoFile: "Select Video File",
    videoUrlPlaceholder: "https://example.com/basketball-game.mp4",
    orEnterUrl: "or enter a URL",
  },
};
