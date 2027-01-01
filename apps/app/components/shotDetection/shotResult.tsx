import { ShotEventComponent } from "@/components/shotDetection/shotEvents";
import { useI18n } from "@/lib/i18n";
import type {
  ShotDetectionDetail,
  ShotEvent,
} from "@/lib/queries/shot-detection";
import {
  useAssignShotEventPlayerMutation,
  useGenerateHighlightsMutation,
  useGenerateShotClipMutation,
  useUpdateShotPlayerTrackMutation,
} from "@/lib/queries/shot-detection";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Separator,
} from "@repo/ui";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Film,
  TrendingUp,
} from "lucide-react";
import { DetectionStats } from "./shotStats";

interface ShotDetectionResultProps {
  data: ShotDetectionDetail;
  videoUrl: string;
}

export function ShotDetectionResult({
  data,
  videoUrl,
}: ShotDetectionResultProps) {
  const { t } = useI18n();

  const generateHighlightsMutation = useGenerateHighlightsMutation();
  const generateShotClipMutation = useGenerateShotClipMutation();
  const assignShotEventPlayerMutation = useAssignShotEventPlayerMutation();
  const updateShotPlayerTrackMutation = useUpdateShotPlayerTrackMutation();
  const playerGoals = new Map(
    data.player_tracks.map((track) => [
      track.id,
      data.shot_events.filter(
        (event) => event.is_make && event.playerTrackId === track.id,
      ).length,
    ]),
  );

  const handleAssignPlayerTrack = (
    event: ShotEvent,
    playerTrackId: string | null,
  ) => {
    assignShotEventPlayerMutation.mutate({
      shotId: data.id,
      shotEventId: event.id,
      playerTrackId,
    });
  };

  const handleUpdatePlayerTrack = (
    playerTrackId: string,
    field: "displayName" | "jerseyNumber",
    value: string,
  ) => {
    const track = data.player_tracks.find((item) => item.id === playerTrackId);
    if (!track || track[field] === (value || null)) {
      return;
    }

    updateShotPlayerTrackMutation.mutate({
      shotId: data.id,
      playerTrackId,
      displayName: field === "displayName" ? value || null : track.displayName,
      jerseyNumber:
        field === "jerseyNumber" ? value || null : track.jerseyNumber,
    });
  };

  const handleExportPlayerStats = () => {
    const unassignedMadeShots = data.shot_events.filter(
      (event) => event.is_make && event.playerTrackId === null,
    ).length;
    const rows = [
      [
        t("shotDetection.playerId"),
        t("shotDetection.displayName"),
        t("shotDetection.jerseyNumber"),
        t("shotDetection.playerGoals"),
      ],
      ...data.player_tracks.map((track) => [
        track.label,
        track.displayName ?? "",
        track.jerseyNumber ?? "",
        String(playerGoals.get(track.id) ?? 0),
      ]),
      ...(unassignedMadeShots > 0
        ? [[t("shotDetection.unassigned"), "", "", String(unassignedMadeShots)]]
        : []),
    ];
    const csv = rows
      .map((row) =>
        row.map((value) => `"${value.replaceAll('"', '""')}"`).join(","),
      )
      .join("\r\n");
    const url = URL.createObjectURL(
      new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `shot-player-stats-${data.id}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleGenerateClip = async (event: ShotEvent) => {
    if (!videoUrl) {
      return;
    }

    generateShotClipMutation.mutate({
      videoUrl,
      shot_frame: event.frame,
      duration: 3,
    });
  };
  const handleGenerateAllClips = async () => {
    if (!videoUrl) {
      return;
    }

    generateHighlightsMutation.mutate({
      videoUrl,
    });
  };

  return (
    <>
      <Card className="mb-8">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TrendingUp className="h-5 w-5" />
            {t("shotDetection.detectionResults")}
          </CardTitle>
          <CardDescription>
            {t("shotDetection.resultsDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            <DetectionStats
              label={t("shotDetection.totalAttempts")}
              value={data.attempts}
              icon={Film}
            />
            <DetectionStats
              label={t("shotDetection.successfulMakes")}
              value={data.makes}
              icon={CheckCircle2}
            />
            <DetectionStats
              label={t("shotDetection.shootingPercentage")}
              value={`${data.shootingPercentage}%`}
              icon={TrendingUp}
            />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between gap-2">
            {t("shotDetection.shotEventsTimeline")}
            <Button size="sm" onClick={() => handleGenerateAllClips?.()}>
              <Download className="h-3 w-3 mr-1" />
              {t("shotDetection.generateClip")}
            </Button>
          </CardTitle>
          <CardDescription>
            {t("shotDetection.timelineDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Separator className="mb-4" />
          <div className="space-y-2">
            {data.shot_events.map((event) => (
              <ShotEventComponent
                key={event.id}
                event={event}
                playerTracks={data.player_tracks}
                onAssignPlayerTrack={handleAssignPlayerTrack}
                onGenerateClip={handleGenerateClip}
              />
            ))}
          </div>
          {data.shot_events.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <AlertCircle className="mb-4 h-12 w-12 text-muted-foreground" />
              <p className="text-lg font-medium">
                {t("shotDetection.noShotsDetected")}
              </p>
              <p className="text-sm text-muted-foreground">
                {t("shotDetection.noShotsMessage")}
              </p>
            </div>
          )}
        </CardContent>
      </Card>
      {data.player_tracks.length > 0 && (
        <Card className="mt-6">
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle>{t("shotDetection.playerTracks")}</CardTitle>
              <CardDescription>
                {t("shotDetection.playerTracksDescription")}
              </CardDescription>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={handleExportPlayerStats}
            >
              <Download className="mr-1 h-3 w-3" />
              {t("shotDetection.exportPlayerStats")}
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {data.player_tracks.map((track) => (
              <div
                key={track.id}
                className="grid grid-cols-1 gap-3 rounded-md bg-muted p-3 md:grid-cols-[auto_1fr_1fr_auto] md:items-center"
              >
                <div className="font-medium">
                  {t("shotDetection.playerTrackLabel", {
                    label: track.label,
                  })}
                  <p className="text-sm text-muted-foreground">
                    {t("shotDetection.playerGoals")}:{" "}
                    {playerGoals.get(track.id)}
                  </p>
                </div>
                <Input
                  aria-label={`${t("shotDetection.displayName")} ${track.label}`}
                  placeholder={t("shotDetection.displayName")}
                  defaultValue={track.displayName ?? ""}
                  onBlur={(event) =>
                    handleUpdatePlayerTrack(
                      track.id,
                      "displayName",
                      event.currentTarget.value.trim(),
                    )
                  }
                />
                <Input
                  aria-label={`${t("shotDetection.jerseyNumber")} ${track.label}`}
                  placeholder={t("shotDetection.jerseyNumber")}
                  defaultValue={track.jerseyNumber ?? ""}
                  onBlur={(event) =>
                    handleUpdatePlayerTrack(
                      track.id,
                      "jerseyNumber",
                      event.currentTarget.value.trim(),
                    )
                  }
                />
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </>
  );
}
