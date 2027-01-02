# Ranges are inclusive, in source order, with outer declarations first.
module BhRanges
  EXT = { 'rb' => /(?:\.rb|(?:^|\/)(?:Riafile|Rakefile|Gemfile))\z/,
          'c' => /\.(?:c|h)\z/, 'go' => /\.go\z/, 'rs' => /\.rs\z/ }
  FILE = Regexp.union(EXT.values)
  module_function

  def read(path)
    text = File.read(path, encoding: 'UTF-8').scrub
    return braces(text, File.extname(path)) unless EXT['rb'].match?(path)
    items = []
    walk = lambda do |node, scope|
      next unless RubyVM::AbstractSyntaxTree::Node === node
      name = case node.type
             when :CLASS, :MODULE then node.children.first.children.last
             when :DEFN then node.children.first
             when :DEFS then node.children[1]
             end
      if name
        scope = [scope, name].compact.join('.')
        items << [node.first_lineno, node.last_lineno, scope]
      end
      node.children.each { |child| walk.call(child, scope) }
    end
    walk.call(RubyVM::AbstractSyntaxTree.parse(text), nil)
    items
  rescue SyntaxError, ArgumentError
    []
  end

  # Lightweight brace matching, not a compiler. Preserve newlines in comments and literals.
  def braces(text, ext)
    masked = text.gsub(%r{//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\\n])'|`[^`]*`}m) { |s| s.gsub(/[^\n]/, ' ') }
    signature = case ext
                when '.go' then /^\s*func\s+(?:\([^)]*\)\s*)?(\w+)\b/
                when '.rs' then /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|unsafe|const|extern)\s+)*fn\s+(\w+)/
                else /^\s*(?!if\b|while\b|switch\b|for\b|return\b)(?:\w+[\s*]+)+(\w+)\s*\(/
                end
    items = []
    stack = []
    pending = nil
    c = %w[.c .h].include?(ext)
    prefix = nil
    masked.each_line.with_index(1) do |line, n|
      next if line.match?(/^\s*#/)
      if !pending && (!c || stack.empty?)
        if (m = signature.match(line))
          pending = [n, nil, m[1]]
        elsif c && prefix && (m = signature.match(prefix + line))
          pending = [n-1, nil, m[1]]
        end
      end
      prefix = line.match?(/\A[\w\s*]+\z/) ? line : nil if c
      line.scan(/[{};]/) do |token|
        case token
        when '{'
          stack << pending
          items << pending if pending
        when '}'
          item = stack.pop
          item[1] = n if item
        end
        pending = nil
      end
    end
    items.select { |_, last, _| last }
  end

  def owner(items, n)
    items.reverse_each.find { |first, last, _| n.between?(first, last) }
  end
end
