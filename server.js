
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const WebSocket = require("ws");

const PUBLIC_DIR = path.resolve(__dirname, "public");
const UPLOAD_DIR = path.resolve(__dirname, "uploads");
const MAX_FILE_SIZE = 10 * 1024 * 1024;

const server = http.createServer(async (req, res) => {
  let url;

  try {
    url = new URL(req.url, "http://localhost");
  } catch {
    res.writeHead(400);
    return res.end("Bad request");
  }

  // FILE UPLOAD
  if (req.method === "POST" && url.pathname === "/upload") {
    const filename = path.basename(
      (url.searchParams.get("filename") || "download")
        .replace(/[\x00-\x1f\x7f]/g, "")
    ).slice(0, 120) || "download";

    const channel = url.searchParams.get("channel");

    if (!channels.includes(channel)) {
      res.writeHead(400, {"Content-Type":"application/json"});
      return res.end(JSON.stringify({error:"Invalid channel"}));
    }

    try {
      const chunks = [];
      let size = 0;

      for await (const chunk of req) {
        size += chunk.length;

        if (size > MAX_FILE_SIZE) {
          res.writeHead(413, {"Content-Type":"application/json"});
          return res.end(JSON.stringify({
            error:"Maximum file size is 10 MB"
          }));
        }

        chunks.push(chunk);
      }

      if (size === 0) {
        res.writeHead(400, {"Content-Type":"application/json"});
        return res.end(JSON.stringify({error:"Empty file"}));
      }

      const fileBuffer = Buffer.concat(chunks);

      // Check the actual GIF file signature.
      const isGif =
        /^GIF8[79]a$/.test(
          fileBuffer.subarray(0, 6).toString("ascii")
        );

      await fs.promises.mkdir(UPLOAD_DIR, {recursive:true});

      const id = crypto.randomBytes(16).toString("hex");

      await fs.promises.writeFile(
        path.join(UPLOAD_DIR, id + ".bin"),
        fileBuffer
      );

      const metadata = {
        id,
        name:filename,
        size,
        channel,
        isGif
      };

      await fs.promises.writeFile(
        path.join(UPLOAD_DIR, id + ".json"),
        JSON.stringify(metadata)
      );

      const file = {
        kind:"file",
        id,
        name:filename,
        size,
        sender:"Guest",
        channel,
        isGif,
        time:new Date().toISOString(),
        url:"/download/" + id
      };

      history.push(file);
      if (history.length > 100) history.shift();

      for (const client of wss.clients) {
        if (
          client.readyState === WebSocket.OPEN &&
          client.channel === channel
        ) {
          send(client, {type:"file",file});
        }
      }

      res.writeHead(200, {
        "Content-Type":"application/json"
      });

      return res.end(JSON.stringify({success:true,id}));

    } catch (error) {
      console.error("Upload error:",error);

      if (!res.headersSent) {
        res.writeHead(500, {"Content-Type":"application/json"});
        res.end(JSON.stringify({error:"Upload failed"}));
      }
    }

    return;
  }

  // DISPLAY VERIFIED UPLOADED GIFS
  if (
    req.method === "GET" &&
    url.pathname.startsWith("/media/")
  ) {
    const id = url.pathname.slice("/media/".length);

    if (!/^[a-f0-9]{32}$/.test(id)) {
      res.writeHead(404);
      return res.end("File not found");
    }

    try {
      const metadata = JSON.parse(
        await fs.promises.readFile(
          path.join(UPLOAD_DIR,id + ".json"),
          "utf8"
        )
      );

      if (!metadata.isGif) {
        res.writeHead(404);
        return res.end("GIF not found");
      }

      const data = await fs.promises.readFile(
        path.join(UPLOAD_DIR,id + ".bin")
      );

      res.writeHead(200, {
        "Content-Type":"image/gif",
        "Content-Length":data.length,
        "X-Content-Type-Options":"nosniff",
        "Cache-Control":"no-store"
      });

      return res.end(data);

    } catch {
      res.writeHead(404);
      return res.end("GIF not found");
    }
  }

  // FILE DOWNLOAD
  if (
    req.method === "GET" &&
    url.pathname.startsWith("/download/")
  ) {
    const id = url.pathname.slice("/download/".length);

    if (!/^[a-f0-9]{32}$/.test(id)) {
      res.writeHead(404);
      return res.end("File not found");
    }

    try {
      const metadata = JSON.parse(
        await fs.promises.readFile(
          path.join(UPLOAD_DIR,id + ".json"),
          "utf8"
        )
      );

      const fileData = await fs.promises.readFile(
        path.join(UPLOAD_DIR,id + ".bin")
      );

      res.writeHead(200, {
        "Content-Type":"application/octet-stream",
        "Content-Length":fileData.length,
        "Content-Disposition":
          "attachment; filename=\"download\"; filename*=UTF-8''" +
          encodeURIComponent(metadata.name),
        "X-Content-Type-Options":"nosniff",
        "Cache-Control":"no-store"
      });

      return res.end(fileData);

    } catch {
      res.writeHead(404);
      return res.end("File not found");
    }
  }

  // STATIC WEBSITE FILES
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    return res.end("Method not allowed");
  }

  let urlPath;

  try {
    urlPath = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    return res.end("Bad request");
  }

  const relativePath =
    urlPath === "/" ? "index.html" : urlPath.slice(1);

  const filePath = path.resolve(PUBLIC_DIR,relativePath);

  if (
    filePath !== PUBLIC_DIR &&
    !filePath.startsWith(PUBLIC_DIR + path.sep)
  ) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  const contentTypes = {
    ".html":"text/html; charset=utf-8",
    ".png":"image/png",
    ".ico":"image/x-icon",
    ".css":"text/css",
    ".js":"application/javascript",
    ".jpg":"image/jpeg",
    ".jpeg":"image/jpeg",
    ".svg":"image/svg+xml"
  };

  try {
    const data = await fs.promises.readFile(filePath);

    res.writeHead(200,{
      "Content-Type":
        contentTypes[path.extname(filePath).toLowerCase()] ||
        "application/octet-stream"
    });

    return res.end(req.method === "HEAD" ? undefined : data);

  } catch {
    res.writeHead(404);
    return res.end("File not found");
  }
});

const wss = new WebSocket.Server({server});

const history = [];
const channels = ["general","minecraft","ideas"];

function send(ws,data) {
  if(ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function onlineCount() {
  let count = 0;

  for(const client of wss.clients) {
    if(client.readyState === WebSocket.OPEN) count++;
  }

  return count;
}

function updateOnline() {
  const count = onlineCount();

  for(const client of wss.clients) {
    send(client,{
      type:"online",
      count
    });
  }
}

// HEARTBEAT
const heartbeat = setInterval(() => {
  for(const client of wss.clients) {
    if(client.isAlive === false) {
      client.terminate();
      continue;
    }

    client.isAlive = false;
    client.ping();
  }
},15000);

wss.on("close",() => {
  clearInterval(heartbeat);
});

wss.on("connection",ws => {
  ws.isAlive = true;
  ws.name = "Guest";
  ws.channel = "general";

  ws.on("pong",() => {
    ws.isAlive = true;
  });

  send(ws,{
    type:"history",
    messages:history.filter(m => m.channel === ws.channel)
  });

  updateOnline();

  ws.on("message",raw => {
    let data;

    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if(data.type === "name") {
      const name = String(data.name || "")
        .replace(/[<>]/g,"")
        .trim()
        .slice(0,20);

      if(name) ws.name = name;

      send(ws,{
        type:"name",
        name:ws.name
      });

      return;
    }

    if(data.type === "join" && channels.includes(data.channel)) {
      ws.channel = data.channel;

      send(ws,{
        type:"history",
        messages:history.filter(m => m.channel === ws.channel)
      });

      return;
    }

    // SHARE GIPHY GIF
    if(data.type === "gif") {
      let gifUrl;

      try {
        gifUrl = new URL(String(data.url || ""));
      } catch {
        return;
      }

      // Only accept HTTPS GIF media hosted by GIPHY.
      if (
        gifUrl.protocol !== "https:" ||
        !/^media\d*\.giphy\.com$/.test(gifUrl.hostname)
      ) {
        return;
      }

      const gif = {
        kind:"gif",
        name:ws.name,
        url:gifUrl.href,
        channel:ws.channel,
        time:new Date().toISOString()
      };

      history.push(gif);
      if(history.length > 100) history.shift();

      for(const client of wss.clients) {
        if (
          client.readyState === WebSocket.OPEN &&
          client.channel === gif.channel
        ) {
          send(client,{type:"gif",gif});
        }
      }

      return;
    }

    // TEXT MESSAGE
    if(data.type === "message") {
      const text = String(data.text || "")
        .trim()
        .slice(0,500);

      if(!text) return;

      const message = {
        name:ws.name,
        text,
        channel:ws.channel,
        time:new Date().toISOString()
      };

      history.push(message);
      if(history.length > 100) history.shift();

      for(const client of wss.clients) {
        if(
          client.readyState === WebSocket.OPEN &&
          client.channel === message.channel
        ) {
          send(client,{
            type:"message",
            message
          });
        }
      }
    }
  });

  ws.on("close",updateOnline);
  ws.on("error",updateOnline);
});

const PORT = process.env.PORT || 8080;

server.listen(PORT,"0.0.0.0",() => {
  console.log("Discord Lite is running!");
  console.log("Port:",PORT);
  console.log("File uploads enabled. Maximum: 10 MB");
  console.log("GIF uploads and GIPHY sharing enabled.");
});
      
