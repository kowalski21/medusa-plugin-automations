import { createHash } from "node:crypto"
import type { AddressInfo } from "node:net"
import { Server, utils } from "ssh2"

const { STATUS_CODE, OPEN_MODE } = utils.sftp

/** A small in-memory SFTP server for tests: password login, files written, renamed, removed and stat-ed. */
export async function startSftpServer(options: { password?: string; failRename?: boolean } = {}) {
  const { private: privateKey, public: publicKey } = utils.generateKeyPairSync("ed25519")
  // The generated OpenSSH public key already contains the wire bytes in base64.
  const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(publicKey.split(" ")[1], "base64")).digest("base64").replace(/=+$/, "")
  const files = new Map<string, Buffer>()
  /** Seconds since the epoch, per path. A file written without one is stamped now. */
  const modified = new Map<string, number>()
  const state = { authAttempts: 0, connections: 0 }
  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    state.connections += 1
    client.on("authentication", (context) => {
      state.authAttempts += 1
      if (context.method === "password" && context.password === (options.password ?? "secret")) context.accept()
      else context.reject(["password"])
    })
    client.on("error", () => undefined)
    client.on("ready", () => {
      client.on("session", (accept) => {
        accept().on("sftp", (accept) => {
          const sftp = accept()
          const handles = new Map<string, string>()
          const directories = new Map<string, { path: string; sent: boolean }>()
          sftp.on("REALPATH", (id, path) => sftp.name(id, [{ filename: path, longname: path, attrs: {} as any }]))
          const stat = (id: number, path: string) => files.has(path)
            ? sftp.attrs(id, { size: files.get(path)!.length, mode: 0o100644, uid: 0, gid: 0, atime: 0, mtime: modified.get(path) ?? 0 })
            : sftp.status(id, STATUS_CODE.NO_SUCH_FILE)
          sftp.on("STAT", stat)
          sftp.on("LSTAT", stat)
          sftp.on("OPEN", (id, path, flags) => {
            if (flags & OPEN_MODE.WRITE) {
              files.set(path, Buffer.alloc(0))
              modified.set(path, Math.floor(Date.now() / 1000))
            } else if (!files.has(path)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE)
            const handle = Buffer.from(String(handles.size + 1))
            handles.set(handle.toString(), path)
            sftp.handle(id, handle)
          })
          sftp.on("WRITE", (id, handle, offset, data) => {
            const path = handles.get(handle.toString())!
            const current = files.get(path)!
            const next = Buffer.alloc(Math.max(current.length, offset + data.length))
            current.copy(next)
            data.copy(next, offset)
            files.set(path, next)
            sftp.status(id, STATUS_CODE.OK)
          })
          sftp.on("READ", (id, handle, offset, length) => {
            const data = files.get(handles.get(handle.toString())!)!
            if (offset >= data.length) return sftp.status(id, STATUS_CODE.EOF)
            sftp.data(id, data.subarray(offset, offset + length))
          })
          sftp.on("FSTAT", (id, handle) => stat(id, handles.get(handle.toString())!))
          sftp.on("OPENDIR", (id, path) => {
            const handle = Buffer.from(`dir-${directories.size + 1}`)
            directories.set(handle.toString(), { path: path.replace(/\/$/, ""), sent: false })
            sftp.handle(id, handle)
          })
          sftp.on("READDIR", (id, handle) => {
            const directory = directories.get(handle.toString())!
            if (directory.sent) return sftp.status(id, STATUS_CODE.EOF)
            directory.sent = true
            const prefix = directory.path === "." ? "" : `${directory.path}/`
            const names = [...files.keys()].filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/")).map((path) => path.slice(prefix.length))
            if (!names.length) return sftp.status(id, STATUS_CODE.EOF)
            sftp.name(id, names.map((filename) => ({
              filename, longname: `-rw-r--r-- 1 u u ${files.get(prefix + filename)!.length} Jan 1 00:00 ${filename}`,
              attrs: { size: files.get(prefix + filename)!.length, mode: 0o100644, uid: 0, gid: 0, atime: 0, mtime: modified.get(prefix + filename) ?? 0 },
            })))
          })
          sftp.on("CLOSE", (id) => sftp.status(id, STATUS_CODE.OK))
          sftp.on("REMOVE", (id, path) => {
            if (!files.delete(path)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE)
            sftp.status(id, STATUS_CODE.OK)
          })
          sftp.on("RENAME", (id, from, to) => {
            if (options.failRename || !files.has(from)) return sftp.status(id, STATUS_CODE.FAILURE)
            if (files.has(to)) return sftp.status(id, STATUS_CODE.FAILURE)
            files.set(to, files.get(from)!)
            files.delete(from)
            sftp.status(id, STATUS_CODE.OK)
          })
        })
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    port: (server.address() as AddressInfo).port,
    fingerprint, files, modified, state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
