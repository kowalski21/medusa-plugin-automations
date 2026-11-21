import { HeadBucketCommand, ListBucketsCommand, S3Client } from "@aws-sdk/client-s3"
import { MedusaError } from "@medusajs/framework/utils"
import { checkValues, hostAllowed, type LoadedCredential } from "./credentials"

export function s3ClientConfig(credential: LoadedCredential) {
  const values = credential.values
  if (credential.type !== "s3") {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Select an S3 account credential")
  }
  const problems = checkValues("s3", values)
  if (problems.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, problems.join("; "))
  const region = values.region?.trim() || "us-east-1"
  const endpoint = values.endpoint?.trim() ? new URL(values.endpoint.trim()) : undefined
  const destinationHost = endpoint?.hostname || `s3.${region}.amazonaws.com`
  if (!hostAllowed(credential, destinationHost)) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `This S3 account does not allow storage host ${destinationHost}`)
  }
  return {
    region,
    ...(endpoint ? { endpoint: endpoint.toString() } : {}),
    forcePathStyle: values.force_path_style === undefined
      ? Boolean(endpoint || credential.allowed_hosts.length)
      : values.force_path_style === "true",
    credentials: {
      accessKeyId: values.access_key_id.trim(),
      secretAccessKey: values.secret_access_key,
      ...(values.session_token ? { sessionToken: values.session_token } : {}),
    },
  }
}

export async function checkS3Connection(credential: LoadedCredential, bucket?: string) {
  const client = new S3Client(s3ClientConfig(credential))
  try {
    const options = { abortSignal: AbortSignal.timeout(8000) }
    if (bucket) await client.send(new HeadBucketCommand({ Bucket: bucket }), options)
    else await client.send(new ListBucketsCommand({}), options)
    return { ok: true, message: bucket ? `Can access bucket ${bucket}.` : "Connected and allowed to list buckets." }
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
    if (status === 401 || status === 403) {
      return { ok: false, message: "Storage denied this check. Verify the credentials and check permissions. Upload access may be granted separately." }
    }
    if (status === 404 && bucket) return { ok: false, message: "The bucket was not found at this endpoint." }
    return { ok: false, message: "Could not complete the S3 check. Verify the endpoint, region, and network connection." }
  } finally {
    client.destroy()
  }
}
