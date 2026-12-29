SPINEL ?= spinel

aaed: aaed.rb
	$(SPINEL) aaed.rb -o aaed

.PHONY: test
test: aaed
	bash test.sh ruby aaed.rb
	bash test.sh ./aaed
