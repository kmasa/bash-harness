# Capture command output before it reaches Pi; acknowledge each Bash boundary.
require 'json'
require 'tempfile'
require 'io/nonblock'

script, seconds, *ids = ARGV
seconds = Integer(seconds)
progress = File.open(script + '.progress', 'w') if ids.delete('--progress')
progress.sync = true if progress
cap = 1024 * 1024
control, notify = IO.pipe
wait, ack = IO.pipe
out, writer = IO.pipe
wait.nonblock = notify.nonblock = writer.nonblock = false
pid = Process.spawn({'_BH_CONTROL' => notify.fileno.to_s, '_BH_ACK' => wait.fileno.to_s},
                    'bash', '--noprofile', '--norc', script,
                    notify => notify, wait => wait, out: writer, err: writer, pgroup: true)
[notify, wait, writer].each(&:close)
kill_group = proc do
  Process.kill('KILL', -pid)
rescue Errno::ESRCH
end
Signal.trap('TERM', &kill_group)

records = []
log = nil
def now = Process.clock_gettime(Process::CLOCK_MONOTONIC)
deadline = now + seconds
start_log = lambda do |cwd, status = 0|
  log&.close
  log = if ids.empty?
          Tempfile.create(['h_', '.log'])
        else
          File.open(File.join(ENV.fetch('OUTPUT'), ids.fetch(records.size)), 'wx', 0600)
        end
  log.binmode
  log.sync = true
  prev = records.last
  records << {previousStatus: status, cwd: cwd, start: Time.now.to_f, log: log.path,
              size: 0, lines: 0, pid: pid}
  if progress
    stats = ids.empty? ? (prev ? prev[:size] : 0) : prev&.values_at(:size, :lines)
    progress.puts JSON.generate([records.last, stats])
  end
  deadline = now + seconds
end

readers = [control, out]
drain = lambda do
  loop do
    data = out.read_nonblock(65536, exception: false)
    readers.delete(out) unless data
    break unless data.is_a?(String)
    start_log.call(Dir.pwd) unless log # Bash diagnostic before its first boundary
    rec = records.last
    chunk = data.byteslice(0, cap - rec[:size])
    unless chunk.empty?
      log.write(chunk)
      rec[:lines] += 1 if rec[:size].zero? || rec[:endsNL]
      rec[:lines] += chunk.count("\n")
      rec[:endsNL] = chunk.end_with?("\n")
      rec[:lines] -= 1 if rec[:endsNL]
      rec[:size] += chunk.bytesize
    end
    throw :stop, 'output-limit' if chunk.bytesize < data.bytesize
  end
end

pending = ''.b
first_boundary = true
status = nil
begin
  reason = catch(:stop) do
    until (status = Process.waitpid2(pid, Process::WNOHANG)&.last)
      remaining = deadline - now
      throw :stop, 'timeout' if remaining <= 0
      ready = IO.select(readers, nil, nil, [0.1, remaining].min)
      next unless ready
      ready.first.each do |io|
        if io == out
          drain.call
        elsif (data = control.read_nonblock(65536, exception: false)).nil?
          readers.delete(control)
        elsif data != :wait_readable
          pending << data
          next unless pending.end_with?("\0")
          # Bash waits for our ack before producing output for the next command.
          drain.call
          cwd = pending.delete_suffix("\0").force_encoding('UTF-8').scrub
          previous = cwd.slice!(/\A\d+:/).to_i
          start_log.call(cwd, previous) unless first_boundary && log
          first_boundary = false
          pending.clear
          ack.syswrite('.')
        end
      end
    end
    drain.call
    nil
  end
ensure
  kill_group.call if reason || !status
  status ||= Process.waitpid2(pid).last
  log&.close
end

File.write(script + '.json', JSON.generate(records: records, ended: Time.now.to_f, reason: reason))
exit 124 if reason == 'timeout'
exit 125 if reason
exit(status.exitstatus || 128 + status.termsig)
