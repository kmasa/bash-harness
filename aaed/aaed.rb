#!/usr/bin/env ruby
require 'open3'

class Editor
  Request = Struct.new(:target, :op, :text, :order, :destination)

  def initialize(source)
    @source = source
    @offsets = [0]
    source.each_line { |line| @offsets << @offsets.last + line.length }
    @requests = []
  end

  ADDRESS = %r{\d+|\$|/(?:\\.|[^/\\])+/}
  RANGE_END = /#{ADDRESS}|\+\d+/

  def address(value, after: nil)
    return after + value.to_i if after && value.start_with?('+')
    return @offsets.size - 1 if value == '$'
    return value.to_i unless value.start_with?('/')
    pattern = Regexp.new(value[1...-1])
    found = nil
    @source.each_line.with_index(1) do |line, n|
      next if after && n <= after
      next unless pattern.match?(line.chomp)
      return n if after
      raise "ambiguous #{value}: lines #{found} and #{n}" if found
      found = n
    end
    found || raise("no match: #{value}#{" after line #{after}" if after}")
  end

  def range(first, last)
    start = address(first)
    target = start..(last ? address(last, after: start) : start)
    raise "invalid range: #{target}" unless target.begin.between?(1, target.end) && target.end < @offsets.size
    target
  end

  def lines(target, destination)
    text = @source[@offsets[target.begin - 1]...@offsets[target.end]]
    text = text.delete_suffix("\n")
    text << "\n" unless destination.end == @offsets.size - 1 && !@source.end_with?("\n")
    text
  end

  def apply(input)
    missing_prefix = false
    input.each_line.with_index(1) do |line, n|
      if (n == 1 || missing_prefix) && /\A#{ADDRESS}(?:,#{RANGE_END})?[iacd]\z/.match?(line.chomp)
        raise "stdin:#{n}: missing @@; use @@#{line.chomp}" if missing_prefix
        missing_prefix = true
        line = "@@#{line}"
        warn "aaed: warning: stdin:1: use #{line.chomp} (missing @@ accepted only on the first line)"
      end
      if line.start_with?('@@')
        break if line.chomp == '@@' && input.eof?
        match = /\A@@(?:(#{ADDRESS})(?:,(#{RANGE_END}))?)?([iacd]|\|.*|[mtx](#{ADDRESS})(?:,(#{RANGE_END}))?)\z/.match(line.chomp)
        unless match
          raise "invalid directive at stdin:#{n}: #{line.chomp}\nFor literal text starting with @@, write \\#{line.chomp}"
        end
        first, last, op, dest, dest_end = match.captures
        text = +''
        if op.start_with?('|')
          text = op[1..]
          raise "empty filter at stdin:#{n}" if text.strip.empty?
          op = '|'
        elsif !first
          raise "missing address at stdin:#{n}"
        end
        raise "i and a require a single line: #{line.chomp}" if last && %w[i a].include?(op)
        target = if !first
                   1..(@offsets.size - 1)
                 elsif op == 'i' && first == '1' && @source.empty?
                   1..1
                 else
                   range(first, last)
                 end
        destination = nil
        if dest
          op = op[0]
          if op == 'x'
            destination = range(dest, dest_end)
          else
            raise "expected a single destination: #{line.chomp}" if dest_end
            destination = address(dest)
            raise "invalid destination: #{dest}" unless destination.between?(0, @offsets.size - 1)
            raise "move destination inside source: #{line.chomp}" if op == 'm' && target.cover?(destination)
          end
        end
        @requests << Request.new(target, op, text, @requests.size, destination)
      else
        request = @requests.last
        unless request && %w[i a c].include?(request.op)
          raise "stdin:#{n}: expected a directive starting with @@, e.g. @@60i or @@60,61c"
        end
        request.text << line.sub(/\A\\@@/, '@@')
      end
    end
    raise 'expected a directive' if @requests.empty?

    edits = @requests.flat_map do |request|
      first, last = request.target.begin, request.target.end
      start, finish = @offsets[first - 1], @offsets[last]
      text = request.text
      case request.op
      when 'm', 't'
        dest = request.destination
        at = @offsets[dest]
        copy = lines(request.target, dest..dest)
        copy = "\n" + copy if at == @source.length && !@source.end_with?("\n")
        changes = [[at, at, request.order, dest..dest, copy]]
        changes << [start, finish, request.order, request.target, ''] if request.op == 'm'
        next changes
      when 'x'
        other = request.destination
        next [[start, finish, request.order, request.target, lines(other, request.target)],
              [@offsets[other.begin - 1], @offsets[other.end], request.order, other, lines(request.target, other)]]
      end
      if request.op != 'd' && text.empty?
        raise "missing text for #{request.target}#{request.op}"
      end
      case request.op
      when 'i' then finish = start
      when 'a'
        start = finish
        text = "\n" + text unless @source[finish - 1] == "\n"
      end
      [[start, finish, request.order, request.target, text]]
    end

    edits.sort!
    edits.each_cons(2) do |left, right|
      raise "overlapping edits: #{left[3].inspect} and #{right[3].inspect}" if left[1] > right[0]
    end
    edits.each do |edit|
      start, finish, order, target, command = edit
      next unless @requests[order].op == '|'
      output, status = Open3.capture2('bash', '-o', 'pipefail', '-c', command,
                                     stdin_data: @source[start...finish])
      raise "filter failed on #{target}: #{command}" unless status.success?
      edit[4] = output
    end
    edits.reverse_each { |start, finish, _, _, text| @source[start...finish] = text }
    @source
  end
end

if ARGV == ['--version']
  puts 'aaed 0.0.1'
  exit 0
end

if ARGV == ['--help']
  puts <<~'HELP'
    aaed - AI Agent Editor
    Usage: aaed FILE < PATCH
           aaed --help
           aaed --version

    Edit a file in place. Commands:
      i insert before, a append after, c change, d delete
      m move, t copy, x swap, | filter through a shell command
    Use @@1i to create a missing file or insert into an empty file.
    Addresses always refer to the original file, in any order.

    aaed new.py <<'EOF'
    @@1i
    print("hello")
    EOF

    Multiple edits to an existing file:
    aaed file.py <<'EOF'
    @@1i
    from dataclasses import dataclass
    @@2,3c
    @dataclass
    class User:
        name: str
    @@4,$|sed 's/old_name/new_name/g'
    EOF

    N and M are 1-based. Ranges include both ends. $ is the last line.
    /REGEX/ selects a unique original line. Escape / as \/. Example: @@/groupOrder: null,/a
    A regex range end selects the first match after the start: @@/^class User/,/^end$/c
    A relative end includes N more lines: @@/^class User/,+2c replaces three lines.
      @@Ni          insert before N     @@Na          append after N
      @@Nc, @@N,Mc  replace lines       @@Nd, @@N,Md  delete lines
      @@N,MmK       move after K        @@N,MtK       copy after K (0 = top)
      @@N,MxP,Q     swap ranges. Single lines work too: @@2m0 @@3t$ @@4x6
      @@N|CMD       filter line N       @@N,M|CMD     filter a range
      @@|CMD        filter the whole file

    Start each @@ directive in column one. For i/a/c, put literal text on the
    following lines until the next directive or EOF. Escape a leading @@ as \@@.
    A standalone @@ on the final line is optional and ignored.
    In Bash, use <<'EOF' and end with one EOF line after all directives.
    A single @ is literal: write @dataclass as-is.

    File transfers via filters (FILE must be a different file):
      @@10,20|tee FILE       copy lines to FILE (overwrite)
      @@10,20|cat > FILE     move lines to FILE (overwrite)
      @@10|cat FILE -        insert FILE before line 10

    Filters run in Bash with pipefail. Selection -> stdin; stdout replaces it
    exactly (empty deletes); stderr passes through. Invalid edits, overlaps
    or failed filters stop aaed before it writes. Only run trusted patches:
    commands can have side effects that aaed cannot undo.
  HELP
  exit 0
end

abort 'usage: aaed FILE' unless ARGV.size == 1
file = ARGV.first
begin
  raise 'expected a regular file' if File.exist?(file) && !File.file?(file)
  editor = Editor.new(File.file?(file) ? File.read(file) : +'')
  result = editor.apply(STDIN)
rescue StandardError => e
  abort "aaed: #{file}: #{e.message} (no edits written)"
else
  File.write(file, result)
end
