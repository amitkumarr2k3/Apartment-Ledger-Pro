import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { PortalShell } from "@/components/portal-shell";
import { useStoredAuth } from "@/lib/hooks";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ETLFileUploadZone } from "@/components/file-upload-zone";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  AlertCircle,
  Loader2,
  Upload,
  Info,
} from "lucide-react";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";

function authHeader(): HeadersInit {
  return {};
}

function etlApiUrl(path: string): string {
  const configuredApi = (import.meta as any).env?.VITE_API_URL as string | undefined;
  return configuredApi
    ? `${configuredApi.replace(/\/$/, "")}/admin/etl${path}`
    : `/api/admin/etl${path}`;
}

export const Route = createFileRoute("/admin/etl")({
  component: Page,
  head: () => ({ meta: [{ title: "Admin · ETL Integration" }] }),
});

function Page() {
  const queryClient = useQueryClient();
  const [uploadedFiles, setUploadedFiles] = useState<{ file: File; kind: string }[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const hasToken = useStoredAuth();

  // Fetch ETL sessions — disabled during SSR (no localStorage on server)
  const {
    data: sessionsData,
    isLoading: isLoadingSessions,
    isFetching: isFetchingSessions,
    isError: isSessionsError,
    refetch: refetchSessions,
  } = useQuery({
    queryKey: ["etl-sessions"],
    enabled: hasToken,
    queryFn: async () => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch(etlApiUrl("/sessions"), {
          headers: authHeader(),
          credentials: "include",
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Failed to fetch processing history (${res.status})`);
        return res.json();
      } finally {
        window.clearTimeout(timeout);
      }
    },
    staleTime: 30_000,
    refetchOnMount: "always",
    refetchInterval: 30_000,
    retry: 2,
  });

  // ETL upload mutation
  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (uploadedFiles.length === 0) {
        throw new Error("Please select at least one file");
      }

      const formData = new FormData();
      for (const { file, kind } of uploadedFiles) {
        formData.append(kind, file);
      }

      const uploadBytes = uploadedFiles.reduce((total, { file }) => total + file.size, 0);
      if (uploadBytes > 100 * 1024 * 1024) {
        throw new Error(
          `Selected files total ${(uploadBytes / 1024 / 1024).toFixed(1)} MB. The ETL upload limit is 100 MB.`,
        );
      }

      let res: Response;
      try {
        res = await fetch(etlApiUrl("/upload"), {
          method: "POST",
          headers: authHeader(),
          credentials: "include",
          body: formData,
        });
      } catch (error) {
        const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        throw new Error(
          `The browser could not receive the ETL upload response (${(uploadBytes / 1024 / 1024).toFixed(1)} MB total). ` +
            `Check the API logs before retrying because processing may already have started. ${detail}`,
        );
      }

      const contentType = res.headers.get("content-type") ?? "";
      const rawBody = await res.text();
      let payload: Record<string, unknown> | null = null;
      if (contentType.includes("application/json") && rawBody.trim()) {
        try {
          payload = JSON.parse(rawBody);
        } catch {
          payload = null;
        }
      }

      if (!res.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Upload failed (HTTP ${res.status})`;
        const details = payload?.error ?? payload?.details;
        const diagnostic =
          typeof details === "string"
            ? details
            : details != null
              ? JSON.stringify(details)
              : rawBody
                  .replace(/<[^>]*>/g, " ")
                  .replace(/\s+/g, " ")
                  .trim()
                  .slice(0, 500);
        throw new Error(diagnostic ? `${message}\n${diagnostic}` : message);
      }

      if (!payload) {
        throw new Error(
          `Server returned an invalid non-JSON response (HTTP ${res.status}): ${rawBody.slice(0, 300)}`,
        );
      }
      return payload;
    },
    onSuccess: (data) => {
      toast.success(data.message || "ETL process completed successfully!");
      console.log("Upload result:", data);
      setUploadedFiles([]);
      queryClient.invalidateQueries({ queryKey: ["etl-sessions"] });
    },
    onError: (error) => {
      toast.error(`Upload failed: ${error instanceof Error ? error.message : "Unknown error"}`);
      console.error("Upload error:", error);
    },
  });

  const handleFileUpload = async () => {
    if (uploadedFiles.length === 0) {
      toast.error("Please select at least one file");
      return;
    }

    setIsUploading(true);
    try {
      await uploadMutation.mutateAsync();
    } finally {
      setIsUploading(false);
    }
  };

  const sessions = sessionsData?.sessions ?? [];

  return (
    <PortalShell title="ETL Integration" persona="admin">
      <div className="space-y-6">
        {/* Header */}
        <div>
          <h1 className="text-3xl font-bold">ETL Integration</h1>
          <p className="text-muted-foreground">
            Upload and process expense, receipt, income, collection, and vendor files
          </p>
        </div>

        {/* Info Alert */}
        <Alert>
          <Info className="h-4 w-4" />
          <AlertTitle>Automated ETL Processing</AlertTitle>
          <AlertDescription>
            Upload expense analysis, receipt analysis, income analysis, collection/SQFT, and vendor
            list files. The system runs the ETL transform automatically and imports the generated
            transactions after successful processing.
          </AlertDescription>
        </Alert>

        {!hasToken && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Authentication required</AlertTitle>
            <AlertDescription>
              No active session found. Please sign out and sign in again from the login page.
            </AlertDescription>
          </Alert>
        )}

        <Tabs defaultValue="upload" className="space-y-4">
          <TabsList>
            <TabsTrigger value="upload">Upload Files</TabsTrigger>
            <TabsTrigger value="history">Processing History</TabsTrigger>
          </TabsList>

          {/* Upload Tab */}
          <TabsContent value="upload" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Upload ETL Files</CardTitle>
                <CardDescription>
                  Select files separately for Expense Analysis, Receipt Analysis, Income Analysis,
                  Collection/SQFT Report, and Vendor List. Re-uploading replaces all previous rows
                  for that input dataset after backing up prior transaction data. The current
                  calendar month is always deferred until next month; Income Analysis replaces
                  overlapping Expected Collection values.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <ETLFileUploadZone
                  onFilesSelected={setUploadedFiles}
                  disabled={isUploading || uploadMutation.isPending}
                />

                {uploadedFiles.length > 0 && (
                  <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
                    <p className="text-sm text-blue-900">
                      <strong>{uploadedFiles.length}</strong> file(s) ready to process
                    </p>
                  </div>
                )}

                <Button
                  onClick={handleFileUpload}
                  disabled={
                    !hasToken ||
                    uploadedFiles.length === 0 ||
                    isUploading ||
                    uploadMutation.isPending
                  }
                  className="w-full"
                  size="lg"
                >
                  {isUploading || uploadMutation.isPending ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Processing...
                    </>
                  ) : (
                    <>
                      <Upload className="mr-2 h-4 w-4" />
                      Start ETL Process
                    </>
                  )}
                </Button>

                {uploadMutation.data && (
                  <Card className="border-emerald-200 bg-emerald-50">
                    <CardHeader>
                      <CardTitle className="text-emerald-900 text-base">
                        <CheckCircle2 className="inline mr-2 h-4 w-4" />
                        ETL Process Successful
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2 text-sm text-emerald-900">
                      <p>
                        <strong>Backup:</strong> {uploadMutation.data.stats?.backup?.rowCount ?? 0}{" "}
                        prior transaction row(s) backed up
                        {uploadMutation.data.stats?.backup?.relativePath
                          ? ` to ${uploadMutation.data.stats.backup.relativePath}`
                          : ""}
                      </p>
                      <p>
                        <strong>ETL Transactions Reconciled:</strong>{" "}
                        {uploadMutation.data.stats?.transactionsImported || 0} of{" "}
                        {uploadMutation.data.stats?.inputRows || 0}
                      </p>
                      <p>
                        <strong>Transactions in database:</strong>{" "}
                        {uploadMutation.data.stats?.databaseRows ?? 0} (
                        {uploadMutation.data.stats?.etlRows ?? 0} ETL, {" "}
                        {uploadMutation.data.stats?.otherRows ?? 0} manual/other)
                      </p>
                      <p>
                        <strong>Failed Rows:</strong>{" "}
                        {uploadMutation.data.stats?.transactionsFailed || 0}
                      </p>
                      <p>
                        <strong>Session ID:</strong>{" "}
                        <code className="text-xs bg-white px-2 py-1 rounded">
                          {uploadMutation.data.sessionId}
                        </code>
                      </p>
                    </CardContent>
                  </Card>
                )}

                {uploadMutation.isError && (
                  <Card className="border-red-200 bg-red-50">
                    <CardHeader>
                      <CardTitle className="text-red-900 text-base">
                        <AlertCircle className="inline mr-2 h-4 w-4" />
                        Upload Failed
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="text-sm text-red-900">
                      <pre className="whitespace-pre-wrap break-words font-sans">
                        {uploadMutation.error?.message}
                      </pre>
                    </CardContent>
                  </Card>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* History Tab */}
          <TabsContent value="history" className="space-y-4">
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <CardTitle>Processing History</CardTitle>
                    <CardDescription>
                      Recent ETL sessions are stored in the database and remain available after
                      logout and login
                    </CardDescription>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => refetchSessions()}
                    disabled={!hasToken || isFetchingSessions}
                  >
                    {isFetchingSessions ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    Refresh
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {isSessionsError ? (
                  <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertTitle>Could not load processing history</AlertTitle>
                    <AlertDescription>
                      Use Refresh to try again. Previously completed ETL sessions remain stored in
                      the database.
                    </AlertDescription>
                  </Alert>
                ) : isLoadingSessions ? (
                  <div className="flex justify-center py-8">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : sessions.length === 0 ? (
                  <div className="text-center py-8">
                    <p className="text-muted-foreground">No processing sessions yet</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Session ID</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Input Files</TableHead>
                          <TableHead>Processed</TableHead>
                          <TableHead>Error</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {sessions.map((session: any) => (
                          <TableRow key={session.id}>
                            <TableCell>
                              <code className="text-xs bg-muted px-2 py-1 rounded">
                                {session.session_id?.substring(0, 8)}...
                              </code>
                            </TableCell>
                            <TableCell>
                              <StatusBadge status={session.status} />
                            </TableCell>
                            <TableCell>
                              {Array.isArray(session.input_files) && session.input_files.length}
                            </TableCell>
                            <TableCell>
                              {formatDistanceToNow(new Date(session.created_at), {
                                addSuffix: true,
                              })}
                            </TableCell>
                            <TableCell>
                              {session.status === "partial" ? (
                                <span className="text-xs text-amber-700">
                                  {session.committed_rows ?? 0} imported, {session.failed_rows ?? 0}{" "}
                                  failed of {session.row_count ?? 0}
                                </span>
                              ) : session.error_message ? (
                                <span className="text-xs text-red-600">
                                  {session.error_message.substring(0, 50)}...
                                </span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Configuration Info */}
        <Card>
          <CardHeader>
            <CardTitle>Configuration</CardTitle>
            <CardDescription>ETL mapping and transformation settings</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <h4 className="font-medium text-sm mb-2">ETL Pipeline Steps</h4>
              <ol className="space-y-2 text-sm text-muted-foreground">
                <li className="flex gap-2">
                  <span className="font-bold text-foreground">1.</span>
                  Files uploaded to processing queue
                </li>
                <li className="flex gap-2">
                  <span className="font-bold text-foreground">2.</span>
                  Python transform script processes files with mapping.yaml
                </li>
                <li className="flex gap-2">
                  <span className="font-bold text-foreground">3.</span>
                  Input files moved to processed folder
                </li>
                <li className="flex gap-2">
                  <span className="font-bold text-foreground">4.</span>
                  Transformed CSV generated in output folder
                </li>
                <li className="flex gap-2">
                  <span className="font-bold text-foreground">5.</span>
                  Transactions automatically imported into database
                </li>
              </ol>
            </div>

            <div>
              <h4 className="font-medium text-sm mb-2">Supported File Types</h4>
              <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
                <div>
                  <p className="font-medium">Expense Files</p>
                  <p className="text-muted-foreground">Expense analysis sheets</p>
                </div>
                <div>
                  <p className="font-medium">Receipt Files</p>
                  <p className="text-muted-foreground">Receipt analysis sheets</p>
                </div>
                <div>
                  <p className="font-medium">Income Files</p>
                  <p className="text-muted-foreground">Income analysis reports</p>
                </div>
                <div>
                  <p className="font-medium">Collection Files</p>
                  <p className="text-muted-foreground">Collection and SQFT reports</p>
                </div>
                <div>
                  <p className="font-medium">Vendor Files</p>
                  <p className="text-muted-foreground">Vendor list data</p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </PortalShell>
  );
}

function StatusBadge({ status }: { status: string }) {
  const config = {
    committed: {
      icon: CheckCircle2,
      label: "Completed",
      className: "bg-emerald-50 text-emerald-700 border-emerald-200",
    },
    partial: {
      icon: AlertTriangle,
      label: "Completed with errors",
      className: "bg-amber-50 text-amber-700 border-amber-200",
    },
    staged: {
      icon: Clock,
      label: "Processing",
      className: "bg-blue-50 text-blue-700 border-blue-200",
    },
    failed: {
      icon: AlertTriangle,
      label: "Failed",
      className: "bg-red-50 text-red-700 border-red-200",
    },
  };

  const cfg = config[status as keyof typeof config] ?? config.staged;
  const Icon = cfg.icon;

  return (
    <Badge variant="outline" className={cfg.className}>
      <Icon className="inline h-3 w-3 mr-1" />
      {cfg.label}
    </Badge>
  );
}
