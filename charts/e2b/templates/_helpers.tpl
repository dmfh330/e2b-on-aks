{{/* 对外域名：未配置 domain 时退化为 <ingressIP>.sslip.io（仅 HTTP）。 */}}
{{- define "e2b.domain" -}}
{{- if .Values.domain -}}
{{- .Values.domain -}}
{{- else if .Values.ingressIP -}}
{{- printf "%s.sslip.io" .Values.ingressIP -}}
{{- else -}}
{{- fail "domain 或 ingressIP 至少需要设置一个" -}}
{{- end -}}
{{- end -}}

{{- define "e2b.tlsEnabled" -}}
{{- if .Values.domain }}true{{ end -}}
{{- end -}}

{{- define "e2b.labels" -}}
app.kubernetes.io/part-of: e2b
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{/* 从预建 Secret 取值的 env 条目。用法：include "e2b.secretEnv" (list . "ENV_NAME" "SECRET_KEY") */}}
{{- define "e2b.secretEnv" -}}
{{- $ctx := index . 0 -}}
- name: {{ index . 1 }}
  valueFrom:
    secretKeyRef:
      name: {{ $ctx.Values.existingSecret }}
      key: {{ index . 2 }}
{{- end -}}

{{/* Redis：Azure Managed Redis，TLS + 访问密钥。 */}}
{{- define "e2b.redisEnv" -}}
- name: REDIS_URL
  value: {{ printf "%s:%v" .Values.redis.host .Values.redis.port | quote }}
- name: REDIS_TLS_ENABLED
  value: "true"
{{ include "e2b.secretEnv" (list . "REDIS_PASSWORD" "REDIS_PASSWORD") }}
{{- end -}}

{{/* ClickHouse 连接串。host 参数：集群内 Pod 用 Service 名，宿主机命名空间里的 orchestrator 用固定 ClusterIP。 */}}
{{- define "e2b.clickhouseEnv" -}}
{{- $ctx := index . 0 -}}
{{ include "e2b.secretEnv" (list $ctx "CLICKHOUSE_PASSWORD" "CLICKHOUSE_PASSWORD") }}
- name: CLICKHOUSE_CONNECTION_STRING
  value: "clickhouse://clickhouse:$(CLICKHOUSE_PASSWORD)@{{ index . 1 }}:9000/default"
{{- end -}}

{{- /*
默认内核与 Firecracker 版本。DEFAULT_FIRECRACKER_VERSIONS 与上游 embed/kubernetes 一致：
创建和恢复沙箱时按模板的发布线（如 v1.17-0）查这张表，键取自 firecrackerVersion 的发布线，
避免 orchestrator 内置默认值指向节点上没有下载的 Firecracker 二进制。
*/ -}}
{{- define "e2b.versionEnv" -}}
{{- $fc := .Values.artifacts.firecrackerVersion -}}
- name: DEFAULT_KERNEL_VERSION
  value: {{ .Values.artifacts.kernelVersion | quote }}
- name: DEFAULT_FIRECRACKER_VERSION
  value: {{ $fc | quote }}
- name: DEFAULT_FIRECRACKER_VERSIONS
  value: {{ dict (regexReplaceAll "^(v[0-9]+\\.[0-9]+-[0-9]+)\\..*$" $fc "${1}") $fc | toJson | quote }}
{{- end -}}

{{- /* OTLP/gRPC endpoint of the built-in collector; empty (telemetry off) when it is disabled. Arg: list ctx host. */ -}}
{{- define "e2b.otelEnv" -}}
{{- $ctx := index . 0 -}}
{{- if $ctx.Values.otelCollector.enabled -}}
- { name: OTEL_COLLECTOR_GRPC_ENDPOINT, value: "{{ index . 1 }}:4317" }
{{- end }}
{{- end -}}

{{/*
ClickHouse 数据卷声明的 spec。volumeClaimTemplates 创建后不可修改：已有 StatefulSet 原样沿用，
clickhouse.storageClass / storageSize 只在首次创建时生效，避免升级因这两个值变化而失败。
*/}}
{{- define "e2b.clickhouseDataSpec" -}}
{{- $spec := dict "accessModes" (list "ReadWriteOnce") "storageClassName" .Values.clickhouse.storageClass "resources" (dict "requests" (dict "storage" .Values.clickhouse.storageSize)) -}}
{{- with lookup "apps/v1" "StatefulSet" .Release.Namespace "clickhouse" -}}
{{- range .spec.volumeClaimTemplates -}}
{{- if eq .metadata.name "data" -}}
{{- $spec = pick .spec "accessModes" "storageClassName" "resources" "volumeMode" -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- toYaml $spec -}}
{{- end -}}

{{/*
psql 连接前的 CA 设置。连接串为 sslmode=verify-ca/verify-full 且未指定 sslrootcert 时，libpq 默认找 ~/.postgresql/root.crt，
这里改用系统 CA（sslrootcert=system 不能与 require 等较弱模式同时使用，所以按条件设置）。
*/}}
{{- define "e2b.psqlSslSetup" -}}
case "$POSTGRES_CONNECTION_STRING" in
  *sslrootcert=*) ;;
  *sslmode=verify-*) export PGSSLROOTCERT=system ;;
esac
{{- end -}}
