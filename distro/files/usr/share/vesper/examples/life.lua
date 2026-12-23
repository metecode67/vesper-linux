-- lua5.4 life.lua: Conway's game of life; Ctrl+C ends it
local w, h, g = 76, 44, {}
math.randomseed(os.time())
for i = 0, w * h - 1 do g[i] = math.random() < 0.28 and 1 or 0 end
io.write("\27[2J\27[?25l")
for gen = 1, 1e9 do
  local n, out = {}, { "\27[H" }
  for y = 0, h - 1 do
    local u, d = (y - 1) % h * w, (y + 1) % h * w
    for x = 0, w - 1 do
      local l, r, c = (x - 1) % w, (x + 1) % w, y * w
      local s = g[u + l] + g[u + x] + g[u + r] + g[c + l] + g[c + r] + g[d + l] + g[d + x] + g[d + r]
      n[c + x] = (s == 3 or s == 2 and g[c + x] == 1) and 1 or 0
    end
  end
  g = n
  for y = 0, h - 1, 2 do
    for x = 0, w - 1 do
      local a, b = g[y * w + x], g[(y + 1) * w + x]
      out[#out + 1] = a == 1 and (b == 1 and "█" or "▀") or (b == 1 and "▄" or " ")
    end
    out[#out + 1] = "\n"
  end
  io.write("\27[38;5;215m", table.concat(out), "\27[0m generation ", gen); io.flush()
  os.execute("sleep 0.04")
end
