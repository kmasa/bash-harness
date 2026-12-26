require 'csv'

rows = CSV.read('published.csv', headers: true)
models = %w[gpt-6-luna gpt-6.1-terra gpt-6.2-sol gpt-6.3-astra]
tasks = %w[task_01_bugfix task_02_refactor]
setups = %w[stock-pi bash-harness freeform]
ids = rows.map { |r| r.values_at('model', 'task', 'setup', 'pass_num') }
abort 'Expected five distinct passes per model, task and setup' unless
  ids.sort == models.product(tasks, setups, %w[1 2 3 4 5]).sort

puts "model\ttask\tsetup\tseconds\tturns\tpassed"
rows.group_by { |r| r.values_at('model', 'task', 'setup') }.each do |key, runs|
  medians = %w[duration_sec turns].map { |field| runs.map { |r| Float(r[field]) }.sort[2] }
  puts [*key, *medians, "#{runs.count { |r| r['status'] == 'passed' }}/5"].join("\t")
end
